# Flag Bisect: changes to Flagsmith

This folder holds every change made to Flagsmith's own repository for Flag Bisect, in one patch file.

- `flag-bisect-flagsmith.patch`: 54 files, about 7,200 lines. It adds a new `flag_bisect` app to the API, a database migration, tests, a frontend page, docs, and small edits to shared Flagsmith files.
- The patch was checked with `git apply --check` against Flagsmith's `main` at commit `be2bd72`. It applies cleanly to that commit.

## How to apply it

1. Clone Flagsmith and make a branch:

   ```bash
   git clone https://github.com/Flagsmith/flagsmith.git
   cd flagsmith
   git checkout -b flag-bisect
   ```

2. Copy the patch file from this repository into the Flagsmith folder, then apply it:

   ```bash
   git apply --check path/to/flag-bisect-flagsmith.patch
   git apply path/to/flag-bisect-flagsmith.patch
   ```

3. If `--check` fails, Flagsmith's `main` has moved on. Ask the project owner to rebase the patch.

Applying the patch changes Flagsmith's code. Do this only on a branch, and review it before you merge anything.
