import { useCallback, useId, useState } from "react";
import type { FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useSession } from "../../app/session";
import {
  Field,
  focusInvalid,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { count, nameRule } from "../auth/auth-validation";
import {
  ownActivity,
  ownProfile,
  peerProfile,
  updateProfile,
} from "./profile-api";
import type { Profile } from "./profile-api";
import { useResource } from "./use-resource";
import "./my-profile.css";

export function Avatar({ name, src }: { name: string; src?: string | null }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const initials = name
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((part) => [...part][0]?.toUpperCase())
    .join("");
  return (
    <span className="avatar" aria-hidden="true">
      {src && failedUrl !== src ? (
        <img
          alt=""
          src={src}
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(src)}
        />
      ) : (
        initials
      )}
    </span>
  );
}

function Activity() {
  const { resource, retry } = useResource(ownActivity);
  return (
    <section className="tile">
      <h2>Recent activity</h2>
      {resource.state === "loading" && <p role="status">Checking activity…</p>}
      {resource.state === "error" &&
        (resource.code === "SERVICE_UNAVAILABLE" ? (
          <p>Activity is unavailable until a source is connected.</p>
        ) : (
          <>
            <p role="alert">{resource.error}</p>
            <button className="secondary" type="button" onClick={retry}>
              Retry activity
            </button>
          </>
        ))}
      {resource.state === "ready" &&
        (resource.data.items.length ? (
          <ul>
            {resource.data.items.map((item) => (
              <li key={item.id}>{item.summary}</li>
            ))}
          </ul>
        ) : (
          <p>No recent activity.</p>
        ))}
    </section>
  );
}

function ProfileSummary({ profile }: { profile: Profile }) {
  return (
    <section className="tile profile-summary" aria-label="Profile summary">
      <div className="profile-identity">
        <Avatar name={profile.display_name} src={profile.avatar_url} />
        <div>
          <h2>{profile.display_name}</h2>
          {profile.github_url && (
            <a href={profile.github_url} rel="noreferrer" target="_blank">
              GitHub profile ↗
            </a>
          )}
        </div>
      </div>
      <div className="profile-details">
        <section>
          <h3>About</h3>
          <p className="bio">{profile.bio ?? "No bio added yet."}</p>
        </section>
        <section>
          <h3>Skills</h3>
          {profile.skills.length ? (
            <ul className="chips">
              {profile.skills.map((skill) => (
                <li className="chip" key={skill}>
                  {skill}
                </li>
              ))}
            </ul>
          ) : (
            <p>No skills added yet.</p>
          )}
        </section>
      </div>
      <div className="profile-actions">
        <Link className="button" to="/profile/edit">
          Edit profile
        </Link>
        <Link className="button secondary" to="/profile/settings">
          Account settings
        </Link>
      </div>
    </section>
  );
}

export function MyProfile() {
  const { resource, retry } = useResource(ownProfile);
  return (
    <>
      <header className="page-heading">
        <h1>My profile</h1>
      </header>
      <div className="my-profile-layout">
        {resource.state === "loading" && (
          <section className="tile skeleton" role="status">
            Loading profile…
          </section>
        )}
        {resource.state === "error" && (
          <Notice error>
            {resource.error}{" "}
            <button className="secondary" type="button" onClick={retry}>
              Retry profile
            </button>
          </Notice>
        )}
        {resource.state === "ready" && (
          <ProfileSummary profile={resource.data} />
        )}
        <div className="profile-overview">
          <section className="tile profile-projects">
            <h2>Assigned projects</h2>
            <p>
              Project assignments are unavailable until a project source is
              connected.
            </p>
          </section>
          <section className="tile">
            <h2>Contributions</h2>
            <p>
              Contributions are unavailable until a contribution source is
              connected.
            </p>
          </section>
          <Activity />
        </div>
      </div>
    </>
  );
}

function optionalUrl(value: string, github = false) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      value.length > 2048
    )
      return false;
    return (
      !github ||
      /^https:\/\/github\.com\/[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}\/?$/i.test(
        value,
      )
    );
  } catch {
    return false;
  }
}

function ProfileForm({ profile }: { profile: Profile }) {
  const submission = useSubmission();
  const { refresh } = useSession();
  const bioId = useId();
  const skillId = useId();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [bio, setBio] = useState(profile.bio ?? "");
  const [skills, setSkills] = useState(profile.skills);
  const [skill, setSkill] = useState("");
  const [revision, setRevision] = useState(0);
  const [current, setCurrent] = useState(profile);
  const [saved, setSaved] = useState(false);

  function addSkill(raw: string) {
    const normalized = raw
      .normalize("NFKC")
      .trim()
      .toLowerCase()
      .normalize("NFKC");
    if (
      count(normalized) < 1 ||
      count(normalized) > 50 ||
      /[\p{Cc}\p{Cs}]/u.test(normalized)
    ) {
      setErrors((before) => ({
        ...before,
        skill: "Enter a skill name with 1–50 characters.",
      }));
      return undefined;
    }
    if (skills.length >= 20 || skills.includes(normalized)) {
      setErrors((before) => ({
        ...before,
        skill: "Enter up to 20 unique skills.",
      }));
      return undefined;
    }
    setSkill("");
    setErrors((before) => ({ ...before, skill: "" }));
    const next = [...skills, normalized];
    setSkills(next);
    return next;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submission.pending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const displayName = value(data, "display_name");
    const avatar = value(data, "avatar_url").trim();
    const github = value(data, "github_url").trim();
    const issues: Record<string, string> = {};
    if (!nameRule.safeParse(displayName).success)
      issues.display_name = "Enter a display name with 2–50 characters.";
    if (count(bio) > 500)
      issues.bio = "Keep your bio to 500 characters or fewer.";
    if (avatar && !optionalUrl(avatar))
      issues.avatar_url = "Enter a valid HTTPS image URL.";
    if (github && !optionalUrl(github, true))
      issues.github_url = "Enter an HTTPS link to a GitHub profile.";
    setSaved(false);
    setErrors(issues);
    if (Object.keys(issues).length) {
      focusInvalid(form, issues);
      return;
    }
    const selected = skill.trim() ? addSkill(skill) : skills;
    if (!selected) return;
    void submission.run(async (signal) => {
      const updated = await updateProfile(
        {
          display_name: displayName,
          bio: bio.trim() ? bio : null,
          avatar_url: avatar || null,
          github_url: github || null,
          skills: selected,
        },
        signal,
      );
      setCurrent(updated);
      setBio(updated.bio ?? "");
      setSkills(updated.skills);
      setRevision((last) => last + 1);
      setSaved(true);
      refresh();
    });
  }

  return (
    <>
      {saved && <Notice>Your profile was saved.</Notice>}
      {submission.error && <Notice error>{submission.error}</Notice>}
      <form
        key={revision}
        className="form-stack tile editor"
        onSubmit={submit}
        noValidate
        aria-busy={submission.pending}
      >
        <Field
          name="display_name"
          label="Display name"
          defaultValue={current.display_name}
          readOnly={submission.pending}
          required
          error={errors.display_name}
        />
        <div className="field">
          <label htmlFor={bioId}>Bio</label>
          <textarea
            id={bioId}
            name="bio"
            value={bio}
            readOnly={submission.pending}
            rows={4}
            aria-invalid={Boolean(errors.bio)}
            aria-describedby={`${bioId}-help`}
            onChange={(event) => setBio(event.currentTarget.value)}
          />
          <span
            id={`${bioId}-help`}
            className={errors.bio ? "error-text" : "hint"}
          >
            {errors.bio || `${count(bio)} / 500 characters`}
          </span>
        </div>
        <Field
          name="avatar_url"
          label="Avatar URL"
          type="url"
          defaultValue={current.avatar_url ?? ""}
          readOnly={submission.pending}
          hint="Use an HTTPS image link from an approved host."
          error={errors.avatar_url}
        />
        <div className="field">
          <label htmlFor={skillId}>Skills</label>
          <ul className="chips">
            {skills.map((entry) => (
              <li className="chip" key={entry}>
                {entry}
                <button
                  className="remove"
                  type="button"
                  disabled={submission.pending}
                  aria-label={`Remove ${entry}`}
                  onClick={() => {
                    setSkills((previous) =>
                      previous.filter((item) => item !== entry),
                    );
                    document.getElementById(skillId)?.focus();
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <div className="input-action">
            <input
              id={skillId}
              name="skill"
              value={skill}
              readOnly={submission.pending}
              aria-describedby={`${skillId}-help`}
              aria-invalid={Boolean(errors.skill)}
              onChange={(event) => setSkill(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (!submission.pending) addSkill(skill);
                }
              }}
            />
            <button
              type="button"
              className="secondary"
              disabled={submission.pending}
              onClick={() => addSkill(skill)}
            >
              Add skill
            </button>
          </div>
          <span
            id={`${skillId}-help`}
            className={errors.skill ? "error-text" : "hint"}
          >
            {errors.skill || "Add up to 20 unique skills."}
          </span>
        </div>
        <Field
          name="github_url"
          label="GitHub profile URL"
          type="url"
          defaultValue={current.github_url ?? ""}
          readOnly={submission.pending}
          hint="A public link to your GitHub profile."
          error={errors.github_url}
        />
        <div className="form-actions">
          <button type="submit" disabled={submission.pending}>
            {submission.pending ? "Saving…" : "Save changes"}
          </button>
          <Link className="button secondary" to="/profile">
            Cancel
          </Link>
        </div>
        {submission.pending && (
          <span className="sr-only" role="status">
            Saving profile
          </span>
        )}
      </form>
    </>
  );
}

export function EditProfile() {
  const { resource, retry } = useResource(ownProfile);
  return (
    <>
      <header className="page-heading">
        <h1>Edit profile</h1>
        <p>Update your display name, bio, links, and skills.</p>
      </header>
      {resource.state === "loading" && (
        <section className="tile skeleton" role="status">
          Loading profile…
        </section>
      )}
      {resource.state === "error" && (
        <Notice error>
          {resource.error}{" "}
          <button className="secondary" onClick={retry}>
            Retry profile
          </button>
        </Notice>
      )}
      {resource.state === "ready" && <ProfileForm profile={resource.data} />}
    </>
  );
}

export function PeerProfile() {
  const { id } = useParams();
  const loader = useCallback(
    (signal: AbortSignal) => peerProfile(id ?? "", signal),
    [id],
  );
  const { resource, retry } = useResource(loader);
  if (resource.state === "loading")
    return <p role="status">Checking profile access…</p>;
  const transient =
    resource.state === "error" &&
    !["PROFILE_NOT_FOUND", "VALIDATION_ERROR"].includes(resource.code ?? "");
  return (
    <>
      <header className="page-heading">
        <h1>Profile unavailable</h1>
        <p>Peer profiles require workspace access.</p>
      </header>
      {transient && (
        <Notice error>
          {resource.error}{" "}
          <button type="button" className="secondary" onClick={retry}>
            Retry profile
          </button>
        </Notice>
      )}
      <Link to="/profile">Return to my profile</Link>
    </>
  );
}
