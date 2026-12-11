import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Config } from "../../config/env.ts";
import { HttpError } from "../../middleware/errors.ts";
import {
  installation,
  providerNumber,
  readProviderJson,
  repositoryPage,
} from "./github.schema.ts";

const apiOrigin = "https://api.github.com";
const oauthOrigin = "https://github.com";
const apiVersion = "2022-11-28";
const responseLimit = 4 * 1024 * 1024;
const permissions = {
  metadata: "read",
  contents: "read",
  pull_requests: "read",
};
const userToken = z.object({ access_token: z.string().min(1).max(4096) });
const expiringUserToken = userToken.extend({
  expires_in: z.number().int().positive().max(28800),
});
const installToken = userToken
  .extend({ token: z.string().min(1).max(4096) })
  .omit({ access_token: true })
  .extend({
    expires_at: z.iso.datetime(),
    permissions: z.strictObject({
      metadata: z.literal("read"),
      contents: z.literal("read"),
      pull_requests: z.literal("read"),
    }),
    repositories: z
      .array(z.object({ id: providerNumber }))
      .max(2000)
      .optional(),
  });
const user = z.object({ id: providerNumber });
const userInstallations = z.object({
  installations: z.array(z.object({ id: providerNumber })).max(100),
});

export const upstreamError = () =>
  new HttpError(
    502,
    "GITHUB_UPSTREAM_ERROR",
    "GitHub could not complete the request.",
  );
export const accessRevoked = () =>
  new HttpError(
    409,
    "REPOSITORY_ACCESS_REVOKED",
    "GitHub repository access is unavailable.",
  );

export class GitHubFailure extends Error {
  readonly status: number;
  readonly retryAt: number | undefined;
  constructor(status: number, retryAt?: number) {
    super("GitHub request failed.");
    this.status = status;
    this.retryAt = retryAt;
  }
}

type ResponsePage<T> = { value: T; more: boolean };
type Credential = { token: string; expiry: number };
type Flight = { epoch: number; pending: Promise<Credential> };

async function boundedBody(response: Response, limit: number) {
  if (!response.body) throw upstreamError();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw upstreamError();
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks),
  );
}

export class GitHubClient {
  private readonly credentials = new Map<string, Credential>();
  private readonly flights = new Map<string, Flight>();
  private readonly active = new Set<string>();
  private requests = 0;
  private readonly delayed = new Map<string, number>();
  private readonly generation = new Map<string, number>();
  private readonly config: Config;
  private readonly key: ReturnType<typeof createPrivateKey>;
  private jwt: Credential | undefined;

  private constructor(
    config: Config,
    key: ReturnType<typeof createPrivateKey>,
  ) {
    this.config = config;
    this.key = key;
  }
  static async create(config: Config) {
    if (!config.GITHUB_APP_ID) return undefined;
    try {
      const key = createPrivateKey(
        await readFile(config.GITHUB_PRIVATE_KEY_FILE),
      );
      if (key.asymmetricKeyType !== "rsa") throw new Error();
      return new GitHubClient(config, key);
    } catch {
      throw new Error("Invalid configuration: GITHUB_PRIVATE_KEY_FILE");
    }
  }
  installUrl(state: string) {
    return this.url(
      oauthOrigin,
      "/apps/" + this.config.GITHUB_APP_SLUG + "/installations/new",
      { state },
    ).href;
  }
  authorizeUrl(state: string, challenge: string) {
    return this.url(oauthOrigin, "/login/oauth/authorize", {
      state,
      client_id: this.config.GITHUB_CLIENT_ID,
      redirect_uri: this.callback,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).href;
  }
  private get callback() {
    return this.config.PUBLIC_ORIGIN + "/api/v1/github/callback";
  }
  private url(
    origin: string,
    path: string,
    query: Record<string, string> = {},
  ) {
    const url = new URL(path, origin);
    if (url.origin !== origin || url.username || url.password)
      throw upstreamError();
    url.search = new URLSearchParams(query).toString();
    return url;
  }
  private appToken() {
    const now = Math.floor(Date.now() / 1000);
    if (this.jwt && this.jwt.expiry > now + 30) return this.jwt.token;
    const part = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const body =
      part({ alg: "RS256", typ: "JWT" }) +
      "." +
      part({
        iat: now - 60,
        exp: now + 300,
        iss: this.config.GITHUB_CLIENT_ID,
      });
    const token =
      body +
      "." +
      sign("RSA-SHA256", Buffer.from(body), this.key).toString("base64url");
    this.jwt = { token, expiry: now + 300 };
    return token;
  }
  private async read<T>(
    url: URL,
    schema: z.ZodType<T>,
    token?: string,
    data?: object | string,
  ): Promise<ResponsePage<T>> {
    const signal = AbortSignal.timeout(5000);
    const headers = new Headers({
      Accept: "application/json",
      "User-Agent": "CodeSync",
    });
    if (url.origin === apiOrigin) {
      headers.set("Accept", "application/vnd.github+json");
      headers.set("X-GitHub-Api-Version", apiVersion);
    }
    if (token) headers.set("Authorization", "Bearer " + token);
    if (data) headers.set("Content-Type", "application/json");
    if (this.requests >= 16) throw new GitHubFailure(429, Date.now() + 1000);
    this.requests++;
    try {
      const response = await fetch(url, {
        headers,
        signal,
        redirect: "error",
        method: data ? "POST" : "GET",
        body:
          typeof data === "string"
            ? data
            : data
              ? JSON.stringify(data)
              : undefined,
      });
      if (!response.ok) {
        const retryAfter = response.headers.get("retry-after");
        const primary = response.headers.get("x-ratelimit-remaining") === "0";
        const reset = Number(response.headers.get("x-ratelimit-reset"));
        const seconds = Number(retryAfter);
        const secondary =
          response.status === 403 &&
          !primary &&
          retryAfter === null &&
          /secondary rate limit|abuse detection/i.test(
            await boundedBody(response, 16_384).catch(() => ""),
          );
        const throttled =
          response.status === 429 ||
          (response.status === 403 &&
            (primary || retryAfter !== null || secondary));
        const retryAt = throttled
          ? Math.max(
              Date.now() +
                (retryAfter && Number.isFinite(seconds) && seconds > 0
                  ? seconds
                  : 60) *
                  1000,
              primary && Number.isFinite(reset) ? reset * 1000 : 0,
            )
          : undefined;
        if (!response.bodyUsed) await response.body?.cancel();
        throw new GitHubFailure(response.status, retryAt);
      }
      const media = response.headers
        .get("content-type")
        ?.split(";", 1)[0]
        ?.trim();
      if (
        !response.body ||
        !media ||
        !/^application\/(?:json|[\w.-]+\+json)$/i.test(media)
      ) {
        await response.body?.cancel();
        throw upstreamError();
      }
      const parsed = schema.safeParse(
        readProviderJson(await boundedBody(response, responseLimit)),
      );
      if (!parsed.success) throw upstreamError();
      // Page numbers are advanced locally. A Link header never controls an upstream URL.
      return {
        value: parsed.data,
        more: /;\s*rel="next"/.test(response.headers.get("link") ?? ""),
      };
    } catch (error) {
      if (error instanceof GitHubFailure || error instanceof HttpError)
        throw error;
      throw upstreamError();
    } finally {
      this.requests--;
    }
  }
  async prove(code: string, verifier: string, candidate: string | null) {
    const token = (
      await this.read(
        this.url(oauthOrigin, "/login/oauth/access_token"),
        userToken,
        undefined,
        {
          client_id: this.config.GITHUB_CLIENT_ID,
          client_secret: this.config.GITHUB_CLIENT_SECRET,
          redirect_uri: this.callback,
          code,
          code_verifier: verifier,
        },
      )
    ).value.access_token;
    const actor = (await this.read(this.url(apiOrigin, "/user"), user, token))
      .value;
    const eligible: z.infer<typeof installation>[] = [];
    for (let page = 1; page <= 10; page++) {
      const result = await this.read(
        this.url(apiOrigin, "/user/installations", {
          per_page: "100",
          page: String(page),
        }),
        userInstallations,
        token,
      );
      for (const entry of result.value.installations) {
        if (candidate && entry.id !== candidate) continue;
        const current = await this.appInstallation(entry.id);
        if (current?.account.id !== actor.id) continue;
        eligible.push(current);
        if (candidate) return current;
        if (eligible.length > 1) throw accessRevoked();
      }
      if (!result.more && eligible[0]) return eligible[0];
      if (!result.more) break;
    }
    throw accessRevoked();
  }
  async reviewGrant(code: string, verifier: string) {
    const { value } = await this.read(
      this.url(oauthOrigin, "/login/oauth/access_token"),
      expiringUserToken,
      undefined,
      {
        client_id: this.config.GITHUB_CLIENT_ID,
        client_secret: this.config.GITHUB_CLIENT_SECRET,
        redirect_uri: this.callback,
        code,
        code_verifier: verifier,
      },
    );
    const expires = new Date(Date.now() + value.expires_in * 1000);
    return {
      token: value.access_token,
      actor: await this.reviewActor(value.access_token),
      expires,
    };
  }
  async reviewActor(token: string) {
    return (await this.read(this.url(apiOrigin, "/user"), user, token)).value
      .id;
  }
  async reviewUserRead<T>(token: string, path: string, schema: z.ZodType<T>) {
    return (await this.read(this.url(apiOrigin, path), schema, token)).value;
  }
  async reviewRepositoryAccess(
    token: string,
    installationId: string,
    repositoryId: string,
  ) {
    for (let page = 1; page <= 5; page++) {
      const result = await this.read(
        this.url(
          apiOrigin,
          "/user/installations/" +
            providerNumber.parse(installationId) +
            "/repositories",
          { per_page: "100", page: String(page) },
        ),
        z.object({
          repositories: z.array(z.object({ id: providerNumber })).max(100),
        }),
        token,
      );
      if (result.value.repositories.some((item) => item.id === repositoryId))
        return true;
      if (!result.more) break;
    }
    return false;
  }
  async reviewUserWrite<T>(
    token: string,
    path: string,
    schema: z.ZodType<T>,
    body: object,
  ) {
    return (await this.read(this.url(apiOrigin, path), schema, token, body))
      .value;
  }
  async appInstallation(id: string) {
    try {
      const result = await this.read(
        this.url(apiOrigin, "/app/installations/" + id),
        z.unknown(),
        this.appToken(),
      );
      const current = installation.safeParse(result.value);
      return current.success &&
        !current.data.suspended_at &&
        (current.data.permissions.pull_requests === "read" ||
          this.config.GITHUB_REVIEWS_ENABLED) &&
        current.data.app_id === this.config.GITHUB_APP_ID &&
        current.data.id === id
        ? current.data
        : undefined;
    } catch (error) {
      if (
        error instanceof GitHubFailure &&
        [403, 404].includes(error.status) &&
        error.retryAt === undefined
      )
        return undefined;
      throw error;
    }
  }
  invalidate(installationId: string) {
    for (const key of this.credentials.keys())
      if (key.startsWith(installationId + ":")) this.credentials.delete(key);
    if (
      [...this.flights.keys()].some((key) =>
        key.startsWith(installationId + ":"),
      )
    )
      this.generation.set(
        installationId,
        (this.generation.get(installationId) ?? 0) + 1,
      );
  }
  private async installationToken(id: string, repo?: string) {
    const key = id + ":" + (repo ?? "selected");
    const cached = this.credentials.get(key);
    if (cached && cached.expiry > Date.now() + 60000) return cached.token;
    const epoch = this.generation.get(id) ?? 0;
    const flight = this.flights.get(key);
    if (flight?.epoch === epoch) return (await flight.pending).token;
    if (this.credentials.size > 500) this.credentials.clear();
    const body = repo
      ? '{"permissions":' +
        JSON.stringify(permissions) +
        ',"repository_ids":[' +
        providerNumber.parse(repo) +
        "]}"
      : { permissions };
    const pending = this.read(
      this.url(apiOrigin, "/app/installations/" + id + "/access_tokens"),
      installToken,
      this.appToken(),
      body,
    )
      .then(({ value }) => {
        const credential = {
          token: value.token,
          expiry: Date.parse(value.expires_at),
        };
        if (
          credential.expiry <= Date.now() ||
          (repo &&
            value.repositories &&
            (value.repositories.length !== 1 ||
              value.repositories[0]?.id !== repo))
        )
          throw upstreamError();
        if ((this.generation.get(id) ?? 0) !== epoch) throw accessRevoked();
        this.credentials.set(key, credential);
        return credential;
      })
      .finally(() => {
        if (this.flights.get(key)?.pending === pending)
          this.flights.delete(key);
      });
    this.flights.set(key, { epoch, pending });
    return (await pending).token;
  }
  async get<T>(
    id: string,
    path: string,
    schema: z.ZodType<T>,
    query: Record<string, string> = {},
    repo?: string,
  ) {
    const retryAt = this.delayed.get(id);
    if (retryAt && retryAt > Date.now()) throw new GitHubFailure(429, retryAt);
    this.delayed.delete(id);
    if (this.active.has(id) || this.active.size >= 12)
      throw new GitHubFailure(429, Date.now() + 1000);
    this.active.add(id);
    try {
      const target = this.url(apiOrigin, path, query);
      const token = await this.installationToken(id, repo);
      try {
        return await this.read(target, schema, token);
      } catch (error) {
        if (!(error instanceof GitHubFailure) || error.status !== 401)
          throw error;
        this.invalidate(id);
        if (!(await this.appInstallation(id))) throw accessRevoked();
        return await this.read(
          target,
          schema,
          await this.installationToken(id, repo),
        );
      }
    } catch (error) {
      if (error instanceof GitHubFailure && error.retryAt) {
        for (const [key, time] of this.delayed)
          if (time <= Date.now()) this.delayed.delete(key);
        if (this.delayed.size < 1000) this.delayed.set(id, error.retryAt);
      }
      throw error;
    } finally {
      this.active.delete(id);
    }
  }
  repositories(id: string, page: number, limit: number) {
    return this.get(id, "/installation/repositories", repositoryPage, {
      page: String(page),
      per_page: String(limit),
    });
  }
}
