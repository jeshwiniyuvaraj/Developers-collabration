import { profileMissing, unavailable } from "../../middleware/errors.ts";
import type { Profile, ProfileRepository } from "./profile.repository.ts";
import { avatarUrl, githubUrl } from "./profile.schema.ts";
import type { ProfilePatch } from "./profile.schema.ts";

export class ProfileService {
  private readonly repository: ProfileRepository;
  private readonly avatarOrigins: readonly string[];

  constructor(repository: ProfileRepository, avatarOrigins: readonly string[]) {
    this.repository = repository;
    this.avatarOrigins = avatarOrigins;
  }

  private dto(found: Profile | undefined): Profile {
    if (!found) throw profileMissing();
    const avatar = avatarUrl(this.avatarOrigins).safeParse(found.avatar_url);
    const github = githubUrl.safeParse(found.github_url);
    return {
      user_id: found.user_id,
      display_name: found.display_name,
      bio: found.bio,
      avatar_url: avatar.success ? avatar.data : null,
      github_url: github.success ? github.data : null,
      skills: found.skills,
    };
  }

  async own(userId: string) {
    return this.dto(await this.repository.read(userId));
  }

  async update(userId: string, patch: ProfilePatch) {
    return this.repository.atomic(async (tx) => {
      if (!(await tx.update(userId, patch))) throw profileMissing();
      if (patch.skills !== undefined)
        await tx.replaceSkills(userId, patch.skills);
      return this.dto(await tx.read(userId));
    });
  }

  peer(): never {
    // A peer projection requires current workspace authorization from Module 02.
    throw profileMissing();
  }

  activity(): never {
    throw unavailable(
      "Activity is unavailable until an authorized source is connected.",
    );
  }
}
