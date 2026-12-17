# Changelog

## 0.3.0

- Version tracking in `.skill-catalog.json` (`version` + `digest`).
- `/skills update`, `--check`, `--all`, `--force`; git uses `ls-remote`,
  http uses `ETag`/`Last-Modified`, local sources are hashed.
- Parallel update probes (four at a time) with stable row order.
- `/skills doctor [--fix] [--json]`.
- `--json` output for list, installed, info, search, update `--check`, doctor.
- `/skills rm --disabled`.
- Atomic placement: staging dir + rename, marker written before the swap.
- One mutation lock per agent dir; stale locks expire after ten minutes.
- `tests/` in the repo, offline mode, lock suite, typecheck script.
- Split `index.ts` into views, install, manage, browse, update, progress,
  doctor, lock and shared types.

## 0.2.0

- Disable / enable copies under `skills-disabled/`.
- `/skills import` from local paths and URLs, with `--catalog` registration.
- `--dry-run` preview and `requires` dependency resolution.
- In-place filter (`/`) and sort (`s`) in the multi-select browser.
- `--with-deps`, dependency prompt, delete/enable in the same batch.

## 0.1.0

- Catalog browsing, multi-select install/delete, live download progress.
- Real copies with markers, managed/unmanaged safety, auto reload once.
