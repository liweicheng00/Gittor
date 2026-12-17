#!/usr/bin/env bash
# Builds the repository for the brand film in <dir>: a small web app, "atlas", with many branches and
# merges, so the log shows a rich graph. The dates are in the last 14 days, so no branch is stale.
# With "worktrees", each task of the coding agent has its own worktree next to <dir>.
# Usage: scripts/video/film/make-film-repo.sh <dir> [worktrees]
set -euo pipefail
dir=${1:?usage: make-film-repo.sh <dir>}
rm -rf "$dir"
mkdir -p "$dir" && cd "$dir"
git init -q -b main
git config user.name "Ada Lovelace" && git config user.email ada@example.com && git config commit.gpgsign false
day=14
hour=9
# c <author> <message>: commits all changes, each commit some hours after the one before.
c() {
  hour=$((hour + 3)); if [ $hour -gt 19 ]; then hour=9; day=$((day - 1)); fi
  local when; when=$(date -u -d "$day days ago $hour:00" +%Y-%m-%dT%H:%M:%S)
  git add -A
  GIT_AUTHOR_DATE="$when" GIT_COMMITTER_DATE="$when" git commit -q -m "$2" --author="$1"
}
m() {
  hour=$((hour + 2)); local when; when=$(date -u -d "$day days ago $hour:00" +%Y-%m-%dT%H:%M:%S)
  GIT_AUTHOR_DATE="$when" GIT_COMMITTER_DATE="$when" git merge -q --no-ff "$1" -m "Merge branch '$1'"
}
ADA="Ada Lovelace <ada@example.com>"; GRACE="Grace Hopper <grace@example.com>"; LIN="Lin Chen <lin@example.com>"; BOT="Atlas Agent <agent@example.com>"

mkdir -p src docs
cat > src/router.ts <<'TS'
export type Route = { path: string; view: string };

export function match(routes: Route[], path: string): Route | undefined {
  return routes.find((r) => r.path === path);
}
TS
printf '# Atlas\n\nMaps for teams.\n' > README.md
c "$ADA" "Start the project"
cat > src/store.ts <<'TS'
export class Store<T> {
  private items = new Map<string, T>();
  set(id: string, item: T) { this.items.set(id, item); }
  get(id: string) { return this.items.get(id); }
}
TS
c "$ADA" "Add a store for the map layers"
git tag v1.0.0

git checkout -q -b feature/search
cat > src/search.ts <<'TS'
export function search(places: string[], query: string): string[] {
  const q = query.toLowerCase();
  return places.filter((p) => p.toLowerCase().includes(q));
}
TS
c "$GRACE" "Search places by name"
git checkout -q main
echo 'export const TILE = 256;' > src/tiles.ts
c "$ADA" "Draw the map in tiles"
git checkout -q feature/search
sed -i 's/return places.filter/return places.slice(0, 500).filter/' src/search.ts
c "$GRACE" "Limit the search to 500 places"
git checkout -q -b fix/zoom main
echo 'export const MAX_ZOOM = 18;' >> src/tiles.ts
c "$LIN" "Stop the zoom at level 18"
git checkout -q main
m fix/zoom
git checkout -q feature/search
echo 'export const DEBOUNCE = 120;' >> src/search.ts
c "$GRACE" "Wait 120 ms before a search"
git checkout -q main
m feature/search
git tag v1.1.0

git checkout -q -b feature/offline
echo 'export const CACHE = "atlas-tiles-v1";' > src/cache.ts
c "$LIN" "Keep the tiles in a cache"
git checkout -q main
printf '\n## Develop\n\n    npm run dev\n' >> README.md
c "$ADA" "Document the dev server"
git checkout -q -b feature/share
echo 'export const link = (id: string) => `https://atlas.example/m/${id}`;' > src/share.ts
c "$GRACE" "Make a link to a map"
git checkout -q feature/offline
echo 'export const MAX_TILES = 4000;' >> src/cache.ts
c "$LIN" "Limit the cache to 4000 tiles"
git checkout -q main
echo 'export const ATTRIBUTION = "© Atlas";' >> src/tiles.ts
c "$ADA" "Show the attribution on the map"
git checkout -q feature/share
echo 'export const copy = (id: string) => navigator.clipboard.writeText(link(id));' >> src/share.ts
c "$GRACE" "Copy the link of a map"
git checkout -q main
m feature/offline
git checkout -q -b fix/retina
sed -i 's/TILE = 256/TILE = 512/' src/tiles.ts
c "$LIN" "Use large tiles on sharp screens"
git checkout -q main
m feature/share
m fix/retina
git tag v1.2.0

# The work of the coding agent: a parser of coordinates. The review of the film is on this branch.
git checkout -q -b agent/parse-coordinates
cat > src/coords.ts <<'TS'
export type Point = { lat: number; lng: number };

export function parse(text: string): Point {
  const [lat, lng] = text.split(",").map(Number);
  return { lat, lng };
}
TS
c "$BOT" "Parse coordinates from text"
cat >> src/coords.ts <<'TS'

export function format(p: Point): string {
  return `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
}
TS
c "$BOT" "Format a point as text"
git checkout -q main
echo 'export const THEME = "dark";' > src/theme.ts
c "$ADA" "Add a dark theme"

git checkout -q -b feature/routes
cat > src/routes.ts <<'TS'
export type Leg = { from: string; to: string; km: number };

export function total(legs: Leg[]): number {
  return legs.reduce((sum, leg) => sum + leg.km, 0);
}
TS
c "$GRACE" "Add the legs of a route"
echo 'export const UNIT = "km";' >> src/routes.ts
c "$GRACE" "wip"
echo 'export const round = (km: number) => Math.round(km * 10) / 10;' >> src/routes.ts
c "$GRACE" "Round the distance of a route"
sed -i 's/UNIT = "km"/UNIT: "km" | "mi" = "km"/' src/routes.ts
c "$GRACE" "fix"
git checkout -q main
echo 'export const LOCALE = "en";' >> src/theme.ts
c "$LIN" "Read the language of the browser"
git checkout -q feature/routes

if [ "${2:-}" = worktrees ]; then
  # wt <folder> <branch> <file> <line> <message>: a new branch of the agent in its own worktree.
  wt() {
    git worktree add -q -b "$2" "../$1" main
    (cd "../$1" && echo "$4" > "src/$3" && c "$BOT" "$5")
  }
  git worktree add -q ../atlas-coords agent/parse-coordinates
  wt atlas-offline agent/offline-sync sync.ts 'export const RETRY = 30;' "Sync the cache when the network is back"
  wt atlas-qr agent/share-qr qr.ts 'export const SIZE = 240;' "Draw a QR code of a link"
  wt atlas-zoom agent/smooth-zoom wheel.ts 'export const STEP = 0.25;' "Zoom with the wheel in small steps"
fi
echo "$dir"
