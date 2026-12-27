# Oodles scheduler UI

This is a separate static UI project. It connects to the existing `stock-node-server` API, which saves schedules to the same PostgreSQL database through its existing `DATABASE_URL`. No database password or employee data is included in this repository.

## Connect to the API

1. Deploy the tested `stock-node-server` main branch to your existing API host. Keep its current `DATABASE_URL`.
2. The API allows `https://nem06.github.io`, `http://127.0.0.1:5173`, and `http://localhost:5173` by default. Set `OODLES_UI_ORIGINS` only to override these with a comma-separated list of UI origins, without repository paths.
3. The first signed-in request migrates existing schedules into employee and dated-shift tables, retaining the previous JSON as a protected backup. `npm run migrate:oodles` can also run this explicitly. Existing stock data is preserved.
4. Open this UI and sign in with your existing username and password. It connects automatically to the configured API.
5. Existing schedules load from PostgreSQL. For a new installation only, import your saved Oodles JSON or HTML once. Future changes save automatically through the API.

`config.js` uses your existing API address, `https://stock-node-server.onrender.com`. Connection settings belong in this deployment file; the page opens directly to sign-in without a server picker or address display. Previously remembered browser overrides are ignored. Sign-in tokens are kept for the current browser session and are scoped to the configured API. The UI never connects directly to PostgreSQL.

The sign-in form supports browser password managers with named username/password fields and standard autocomplete hints. A successful sign-in removes the submitted form and changes the URL to `#schedule`; an expired session restores an empty login form while keeping unsaved schedule edits. The app does not store passwords. In Safari, enable **Settings → AutoFill → User names and passwords** and save the login for `https://nem06.github.io/OodlesScheduling/` (the UI website). Safari controls whether it offers to save or fill a password.

The original private import is outside this UI repo, at `../stock-node-server/oodles-private/Oodles Scheduling Data.json`. It has already been imported into the live database. Keep it private; importing again replaces current scheduling data.

## Run locally

```sh
npm run dev
```

Open `http://127.0.0.1:5173/`. No dependency installation or build is needed to run the UI. Your API server must allow this origin. `UI_PORT` can choose a different port; update the allowed origin to match.

## Host with GitHub Pages

Push this UI project to its own GitHub repository. Publish its root directory through GitHub Pages. The site is plain HTML, CSS, and JavaScript, with no build step; `.nojekyll` is included. Only the UI code goes into this repository. The API server and database stay on their current host.

See [GitHub's Pages publishing-source guide](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

## Daily use

- Set the **Monday** date to open a week. Dates across the entry and visual tables update together. Use **Next week** for the following schedule, or **Copy previous week** when shifts are similar.
- Select Start and End above. The weekly view updates below, using `5 TO CLOSE` or `11:30 TO 2:30`, without AM/PM or unnecessary `:00`. Employee colors and daily/employee/grand totals are preserved.
- The original hours are 11:00–23:30 Sunday–Thursday and 11:00–02:30 the next day Friday–Saturday. Choose **Opening hours** to manage Opening and CLOSE for each weekday, using 24-hour dropdowns. Select the Monday they apply from; earlier weeks keep their hours. A CLOSE time at or before opening is on the following day. Dropdowns, totals and payroll Excel use those hours. Out-of-hours shifts are retained and marked CHECK until corrected.
- Add a person through **Employees → Add employee → Apply changes**. Their row appears automatically in the weekly and payroll views.
- Add one or more **Tags** in Employees, then Apply changes. Presets include Chef, Front of the House, Trainee Chef, Trainee Front of the House and Trainee. Select several for combinations such as Chef + Trainee, or use Custom tag → Add. Up to eight tags are saved per employee; removing a chip removes that tag. Tags appear below employee names in shift entry.
- **Time coverage** below shift entry shows all seven days side by side, with rounded lines and continuous table borders on a clear background. Chef + Front of the House employees appear only in Front of the House, with red bars; both separate tags and a combined custom tag are supported. Their saved tags are retained. Trainee Chef follows Front of the House. Back-to-back shifts share a row, with rounded ends identifying each shift. Overlapping shifts use extra rows: 11–19 is on the first row and 17–CLOSE on the second. Real gaps remain blank. Hover or select a segment for details, or filter by tag. Other multi-tag employees appear in each role; daily staff counts count each person once. +1 means the following day. Opening/CLOSE hours and CHECK warnings apply automatically.
- To reorder employees, open **Employees**, use **↑ / ↓**, then **Apply changes**. The saved order is used for shift entry, weekly schedules and images, payroll, and Excel exports. Employee IDs and existing shifts stay attached to the same person. Cancel discards an unapplied order change.
- Use the **Enabled** checkbox in **Employees** to disable or re-enable someone. Disabled employees are hidden in weeks with no shifts. Their scheduled shifts and payroll history remain visible, with existing shifts available for correction. Enable them again before adding new shifts. Copy previous week skips disabled employees and retains their existing shifts in the target week.
- Wait for **Saved automatically** before closing the page. Saving updates PostgreSQL in the background and does not download a new HTML file.
- Shift edits send only changed employee/date entries. Each shift occupies one database row, reused by weekly schedules and payroll. Adding an employee preserves existing shift records. The UI also supports the previous API's full-save format during deployment.
- Choose the payroll month and **1–15** or **16–month end**, then **Export payroll Excel**. The API creates the supplied layout: Start, End, green daily Hours, blue date headings, employee totals, and daily/grand totals.
- Weekly view includes all-role coverage below the daily totals, aligned under each day. A small blank gap separates the schedule and coverage tables. **Copy weekly image** and **Download weekly image** include these bars and spacing, with the same rounded shift ends, red combined-role bars and employee schedule layout. Copy puts the PNG on your clipboard for pasting into another app; Download saves it as a file. If copying is blocked, allow clipboard access or use Download weekly image. **Download backup** is an optional JSON export.

Incomplete shifts can be saved while you enter them. CHECK marks invalid or incomplete shifts, and payroll export waits until you correct them. Connection failures retry while keeping unsaved edits in the open page. Another window's newer save produces a warning before any overwrite; back up the unsaved changes and reload.

## Development checks

Keep the API checkout next to this project as `../stock-node-server`, or set `OODLES_SERVER_REPO` to its absolute path. Install development dependencies in both projects, then run `npm test` here. The tests run the real API and login against disposable PostgreSQL with synthetic employees. They do not use the deployed database. The scheduling rules in `core.js` are mirrored in the API's `oodles/core.js`; update both together when changing business hours.
