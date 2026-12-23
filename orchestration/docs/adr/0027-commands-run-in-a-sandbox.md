---
status: proposed
date: 2026-12-23
deciders: [owner]
tags: [adr, security, sandbox, tasks, kernel]
---

# ADR-0027: A task's commands run in the allowed folder, inside a sandbox

## Status

`proposed`. The owner accepts by approving it that Apple does not support `sandbox-exec` for
third-party use, and that a wrongly deleted file is not brought back by Engine.

## Context

An allowed folder must let a task work alone, deleting included; a question per command or per
deletion makes the feature useless. The limit is therefore the folder, not the action. Measured on
macOS 26: a deny-default profile runs git, bun, npm and pip, and closes the Keychain, the network
and the Engine's port.

## Decision

1. **One kernel door.** In Manual and Auto commands start only through `runSandboxed`, the only code that names
   `/usr/bin/sandbox-exec`. It takes an argument list, never a shell string it built; the model may
   name a shell as its program. Paths go in as parameters and must be absolute and real.
2. **Deny by default.** The profile allows reading the system and listed tool folders, and reading
   and writing the allowed folder and a scratch folder. The rest of `/Users`, other volumes, the
   data folder, the Keychain services and other processes' information stay closed. The
   environment is built, not inherited.
3. **Fail closed.** A self-test at start must see a write outside, a read outside and the Engine's
   port all refused. If it fails, or off macOS, commands are refused with the reason. Engine
   never falls back or retries outside the sandbox by itself.
4. **Bypass.** A mode the person turns on in Settings after a warning. Commands then run as the
   person, without the sandbox, in their own process group, with a built environment that
   holds no secrets of Engine. The Tasks window shows the mode all the time.
5. **Git.** The profile denies writing `.git/hooks`, `.git/config`, `.git/config.worktree`,
   `.git/commondir` and a root `HEAD`, and denies removing `.git`: the person's own git would run
   what they name, outside the sandbox. `git remote add` and `git config` therefore fail.
6. **Internet.** Closed until the person allows it, once per folder. Then DNS and outgoing port 443
   open; the Engine's port stays closed. Only IPv4, because an IPv4-mapped address
   bypasses the loopback rule. Saved sign-ins stay closed, so private repositories do not work.
7. **Interrupted commands** are not repeated by code. The model is told and decides.

## Consequences

- A wrong deletion happens at once and Engine keeps no copy. Git or a backup is the way back.
- Bypass lets a task read keys, change any file and send data anywhere.
- With the internet allowed, a command can send the folder's contents anywhere. The card says so.
- A child that leaves its process group survives Stop and can still write into the folder.
- A hard link that lay in the folder before the task lets a command change that file outside it.
- Hooks kept outside `.git` and nested repositories are not protected.
- With the internet allowed, port 443 of devices on the local network is reachable.
- A macOS update can break the profile. The self-test then turns commands off.

## Alternatives considered
- **A clone with the difference applied:** needed only to ask before deleting; more code, and it
  breaks virtual environments and git worktrees.
- **A copy of the folder before the first change:** declined by the owner as needless work.
- **Putting deleted files back:** revives files the person renamed and loses their edits.
- **A profile that forbids deleting:** overwriting still destroys, and git breaks.
- **A ready sandbox library:** leaves the Keychain reachable and takes a shell string.
- **A virtual machine:** strongest, but runs Linux programs only.

## Related
[[0026-tasks-saved-steps-policy-permissions]] · [[0024-layered-structure]]
