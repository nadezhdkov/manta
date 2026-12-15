# ADR 0022: A paired phone adds projects Manta found on the computer

- Status: **accepted** (built in the pull request that adds it; the owner asked for it on 2026-12-14)
- Relates to: ADR 0004 (phone first), architecture rule 3; amends the `project.add` and `project.browse` rules of the policy engine

## Context

Until now a paired phone could not add or create a project at all (`project.add` was the owner's at a computer), and the list of
repositories Manta finds under the home folder (`project.browse`) was hidden from it. From the phone the owner could only pick among
projects already added, and the form on the Home screen offered "Add project" and "Create project" only to answer with a refusal.

The reason for the old rule still holds: a lost or stolen phone that is still paired should not be able to look through the owner's
home folder or point an agent at any folder on the computer.

## Decision

1. **A new action, `project.discover`**, for `GET /api/fs/repos`: the names and paths of the git repositories Manta finds under the
   home folder (the same bounded scan as the Welcome screen). Any signed-in user, a paired phone included; never an agent client.
2. **`project.add` from a phone is allowed only for two places**, given to the policy as `context.place`:
   - `found`: the repository is one `/api/fs/repos` would list. The daemon checks it again when the phone adds it; any other path,
     even a real repository, is refused.
   - `default-folder`: a new, empty project made in the default projects folder (`POST /api/projects/create` without another `parent`).
3. **Unchanged:** browsing folders (`project.browse`, `GET /api/fs/dirs`), the computer's setup (`setup.read`), adding any other
   path, choosing another folder for a new project, and removing a project stay with the owner at a computer.

## Consequences

- From a phone, "Add a project" opens Getting started with only the list of found repositories (tick several, add them at once). The
  path field and "Change folder" are not shown on a phone.
- A stolen paired phone can now see the names and paths of the repositories found under the home folder, and add them as projects.
  Adding a project changes no file; running an agent on it already was possible for a phone on any added project. Revoking the device
  ends this.
- When a phone adds a repository, the daemon looks through the home folder again (bounded to 1.5 s). A computer's request does not.

## Built

Policy rule and `place` context, the two routes, the phone's Getting started screen. Tests for the policy, both routes (a found
repository is added, a real repository Manta did not find is refused, a new project only in the default folder) and the screen.
Not tried on a real phone.
