# WebView Animation Rules & References

This app is a plain HTML/CSS/JS application wrapped inside an Android WebView APK. Every UI animation must be hardware-accelerated to run smoothly at 60fps on mobile devices without bloating GPU memory.

## Required Reference Links
Before writing or modifying any animations, consult these resources for motion patterns, timing, and easing curves:
- **Motion AI Docs (use vanilla JS / CSS APIs, not React):** https://motion.dev
- **UI Animation Guide:** https://emilkowal.ski
- **CSS Keyframes Library:** https://animista.net
- **CSS Easing Curves:** https://easings.net

## Strict Android WebView Rules
1. **GPU-Only Properties:** Animate ONLY `transform` (`translate3d`, `scale`, `rotate`) and `opacity`. NEVER animate layout or paint properties (`top`, `left`, `right`, `bottom`, `width`, `height`, `margin`, or `padding`).
2. **Scoped Compositing (`will-change`):** Do NOT leave `will-change` or `translateZ(0)` permanently on elements. Apply `will-change: transform, opacity;` right before/during an active animation and remove it (`transitionend` or animation cleanup) once motion finishes so lower-end Android devices don't suffer from excess GPU layer memory.
3. **Scale-Matched Timings:** Keep small UI controls (buttons, pills, tooltips) fast at `150ms–250ms`, and use `250ms–350ms` for larger surfaces like bottom sheets, drawers, or multi-element transitions. Avoid sluggish `400ms+` transitions.
4. **Directional Easing Curves:** Use responsive `ease-out` curves like `cubic-bezier(0.2, 0.8, 0.2, 1)` for entrances and `cubic-bezier(0.4, 0, 1, 1)` for exits. Avoid generic `linear` or `ease-in-out` on UI panels.
5. **Tap & Touch Responsiveness:** Include `-webkit-tap-highlight-color: transparent;` and `touch-action: manipulation;` on interactive controls so press animations trigger cleanly without mobile tap delay.
6. **Clean Frame Loops & Reduced Motion:** Drive JS-driven motion with `requestAnimationFrame` (never `setInterval` for visual movement), clean up animation frames/listeners on completion, and respect `prefers-reduced-motion`.

## Publication Boundaries

Keep the public repository focused on the product and the material users need to build, run and understand it.

- **Chat-only material** stays out of GitHub unless the user explicitly asks for it there: announcements and social copy, release checklists, review notes, work-in-progress plans, status updates, temporary screenshots, test output and agent scratch files.
- **Never commit or upload** secrets, signing keys, personal data, local absolute paths, raw logs, duplicate binaries or generated test artefacts.
- **GitHub carries** source, tests, CI configuration, user-facing documentation, and intentional release assets. Do not add a branch, tag, PR, Release or repository file just to move chat material around.
- **Keep it tidy:** one focused PR per change, delete merged working branches, and do not attach the same asset in more than one place unless a consumer needs it.
- If a chat-only deliverable needs a reproducible asset, commit the generator and the shipped asset only; leave the copy, notes and discussion in chat.

## Repository workflow

- `origin` is an SSH remote. Pushes use the deploy key the worktree configures in `core.sshCommand`, so `git push origin <branch>` works from here; an `https://` remote has no credentials and will be rejected. `git ls-remote origin` is the fast check before a long job.
- A stacked PR is built on its parent's branch, but the parent lands as one squash commit, so the child's base commit is never in `main`'s history. GitHub then shows the child as conflicting and its diff re-includes the parent's work. Fix it with a rebase, not a merge of `main` into the branch: `git rebase --onto main <parent-tip> <child>`, and check that the resulting tree still matches the one CI tested. The same rebase is the fix when the squash leaves `test:shell-pins` failing, because a pin set in a commit that never landed reads as drift.
- The emulator is used only by `scripts/android-emulator-smoke.sh`. It creates its own AVD, fixes the AVD settings the assertions depend on, and installs the `sdkmanager` pieces it needs, so the command to reproduce a row is that script with `API_LEVEL`, `AVD_NAME`, `SMOKE_IMAGE_TAG`, `SMOKE_LAUNCH_ONLY` and `FAILURE_DIR` set.
