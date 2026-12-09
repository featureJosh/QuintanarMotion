# Upstream

QuintanarMotion is a modified copy of [Remotion](https://github.com/remotion-dev/remotion), used under the Remotion License (see `LICENSE.md`). It is not for sale or relicensing.

- Base: Remotion `v4.0.549` (upstream commit `1c7ec4ee90fcb6e65f798e6cee46a10abf9d1f5c`), imported as a single snapshot commit.
- Remote: `upstream` = `https://github.com/remotion-dev/remotion.git`

## Syncing a newer Remotion release

The import has no upstream history, so apply the diff between release tags:

```sh
git fetch upstream tag v4.0.549 --depth 1
git fetch upstream tag v4.0.NEW --depth 1
git diff v4.0.549 v4.0.NEW | git apply --3way
```

Resolve any conflicts, then update the base tag in this file.
