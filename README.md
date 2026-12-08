# satellite-explorer-data

The data of the Satellite Map App: a scheduled job fetches public data about satellites and the world's clouds,
checks it, converts it and publishes it as plain files on GitHub Pages.
No file here is made by hand: every published file comes from a source below, and no data is kept in git history.

## What is published

`index.json` says what is published and how old each file is. The files: `elements.csv`, `elements/<time>.csv`,
`catalog.json`, `groups.json`, `iss-path.json`, `onboard.json`, `clouds/<hour>.webp`. The files under `state/`
are the job's own working files; the app does not read them.

## Sources and credits

| Published file | Source | Credit |
|---|---|---|
| `elements.csv`, `elements/`, `groups.json` | CelesTrak | Orbit data: CelesTrak (celestrak.org) |
| `catalog.json`, `state/gcat-satcat-rows.tsv`, `state/gcat-orgs.tsv` | GCAT | Satellite facts: data from GCAT (J. McDowell, planet4589.org/space/gcat) |
| `iss-path.json` | NASA's station path | ISS trajectory: NASA/JSC |
| `onboard.json` | The Space Devs | Crew data: The Space Devs, Launch Library 2 |
| `clouds/<hour>.webp`, `state/clear-sky.png` | NOAA GMGSI | NOAA Global Mosaic of Geostationary Satellite Imagery (GMGSI) was accessed on {date} from https://registry.opendata.aws/noaa-gmgsi. |

- GCAT is used under its licence, CC-BY-4.0 (https://planet4589.org/space/gcat/). `catalog.json` joins GCAT's
  facts to CelesTrak's catalog numbers; the two files under `state/` are rows of GCAT's own files.
- `{date}` in NOAA's words is the UTC day in a cloud picture's name: `clouds/20261207T17Z.webp` was accessed on
  Dec 7, 2026.
- The cloud pictures are changed data: re-mapped from NOAA's grid and re-toned against a clear-sky level. They
  are not NOAA's original, unaltered data, and nothing here states or implies endorsement by or affiliation with
  NOAA.
- `index.json` also lists the time stamps of the GOES-18 and GOES-19 pictures (GeoColor: CIRA/NOAA). Those
  pictures are not published here; a browser loads them from NOAA.

## How it runs

`.github/workflows/data.yml` starts `node jobs/run.mjs --out site` and deploys `site/` as a Pages bundle, three
times an hour, at the minutes of `data.job.cron` in the settings.

The workflow keeps itself going. After the publication its last job waits for the next of those minutes and
starts the workflow again (`node jobs/next.mjs`); the schedule line in the workflow is a second start and is not
relied on.

- How the chain is started: by any run. One run by hand is enough (Actions, data, Run workflow, or
  `gh workflow run data.yml`).
- How to tell it is alive: every run rewrites `index.json`, so `made` in
  `index.json` at the data host is never much older than the widest gap between two of those minutes. Older than
  that, the chain has stopped.
- What restarts it: one run by hand. Runs never pile up: of two runs waiting for the same minute only the
  younger starts the next.
- What stops it: disable the workflow, then cancel the run that is waiting.

The settings are in `config/showcase.json`: the part of the app's own settings that the job reads (`slug`, `repo.dataRepo`, `data` and `world.clouds.clearSkyDays`), copied from the app's repo.
