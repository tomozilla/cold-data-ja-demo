# cold-data-ja-demo

English | [日本語](README.ja.md)

A small learning demo for **moving old rows out of a Supabase (Postgres) database into monthly JSON files in Supabase Storage**: measure what is big, export one month of closed support tickets, check the file (row count and SHA-256), delete the rows only if nothing changed in between, find a ticket in the file later, and delete the file when its keep-until date has passed. Plus a tiny **"storage cost inventory"** web app: sizes of every table and bucket, labels (used often / sometimes / to delete, delete after), archivable months, one-click archive, search in an archive, and cleanup of expired files.

> **A personal learning project.** Not an official tool of any company. Plan conditions and prices change; everything here was checked on 2026-12-11.

This is the code for two Japanese articles on Qiita: a how-to (measure, archive, delete, vacuum) and a web-app article about the inventory.

Page/UI texts and code comments are English. Japanese copies (Japanese comments and UI) are in [`ja/`](ja/). All sample data is fictional.

## Files

| File | What it is |
|---|---|
| `sql/01-schema.sql` | Schema (safe to re-run): `cold_private.staff`, `public.support_tickets`, `public.cold_archives` (one row per archived month), `public.cold_labels`, RLS policies, the functions `cold_inventory()`, `cold_archivable_months()`, `cold_delete_archived()`, `cold_mark_files_deleted()`, `cold_staff_names()`, and two private buckets `cold-archive` / `ticket-files` with staff-only policies |
| `sql/02-demo-data.sql` | 30,000 fake tickets over the last 24 months (about 60 MB). Run once |
| `sql/03-demo-users.sql` | Makes `demo-cold-staff@example.com` staff (create the users in the dashboard first) |
| `sql/howto/01-size-by-table.sql` | Table / index / total size per table |
| `sql/howto/02-size-by-bucket.sql` | Files and total size per bucket |
| `sql/howto/03-rows-by-month.sql` | Closed / open tickets per month |
| `sql/howto/04-table-size-now.sql` | Size of the tickets table and the database right now |
| `sql/howto/05-batch-delete.sql` | Delete in batches of 5,000 (for big tables) |
| `sql/howto/06-vacuum-full.sql` | `VACUUM FULL` (locks the table; see the comment) |
| `sql/howto/07-cleanup.sql` | Removes the demo (read the comment first: files go through the Storage API) |
| `scripts/lib.mjs` | Sign-in helper (publishable key + the staff demo user) |
| `scripts/01-upload-sample-files.mjs` | Uploads six fake attachment files (random bytes, 12 MB) to `ticket-files` |
| `scripts/02-archive-month.mjs` | Archives one month: export -> upload (new file name every run) -> download and compare -> delete in the database |
| `scripts/03-find-in-archive.mjs` | Finds one ticket in an archive file |
| `scripts/04-delete-expired.mjs` | Deletes archive files whose `delete_after` date has passed (`--dry-run` first) |
| `scripts/05-check-non-staff.mjs` | Signs in as a non-staff user and tries every step: all should be blocked |
| `app/index.html`, `app/app.js`, `app/style.css` | The inventory page (plain HTML/JS, supabase-js from a CDN) |
| `app/config.example.js` | Copy to `config.js` (git-ignored) and put in your project URL and **publishable** key |
| `ja/` | The same files with Japanese comments and UI |

## Prerequisites

- A Supabase project. It should work on every plan, but I only ran it on Pro; at this size (about 60 MB of database, about 15 MB of files) nothing goes past what the plans include (see Cost).
- Node.js 22+ (`npm install` installs `@supabase/supabase-js` 2.120.0, which declares `node >=22`; I ran it on v24.20.0).
- Two demo users created in **Authentication -> Users -> Add user -> Create new user** ("Auto confirm user" on): `demo-cold-staff@example.com` and `demo-cold-agent@example.com`. Keep the passwords to yourself.

## Steps (how-to)

1. Run `sql/01-schema.sql`, then `sql/02-demo-data.sql` once, then `sql/03-demo-users.sql`.
2. Environment for the scripts (do not commit it):
   `export SUPABASE_URL=https://<PROJECT_REF>.supabase.co SUPABASE_PUBLISHABLE_KEY=<publishable key> STAFF_EMAIL=demo-cold-staff@example.com STAFF_PASSWORD=<password>`
3. `node scripts/01-upload-sample-files.mjs`.
4. Measure: `sql/howto/01`, `02`, `03`. Right after the bulk insert `rows_estimate` is `-1` (the table was never analyzed): that means **unknown**, not 0.
5. Look at **Database -> Settings -> Disk**: the disk is billed on its provisioned size, not on what is used.
6. Archive one month: `node scripts/02-archive-month.mjs 2024-12`. It prints the row count, the file path and `deleted N rows`. If a ticket of that month is added or closed while it runs, the database refuses the delete (`row count changed`), the script removes its own file, and you can simply run it again. A second run for an archived month stops with "already archived".
7. Find a ticket: `node scripts/03-find-in-archive.mjs 2024-12 <ticket id>`.
8. Check the permissions: `AGENT_EMAIL=demo-cold-agent@example.com AGENT_PASSWORD=<password> node scripts/05-check-non-staff.mjs`. Every line should say blocked or 0 rows.
9. `sql/howto/04-table-size-now.sql`: the table size did **not** go down after the delete (dead rows stay until vacuum). `sql/howto/06-vacuum-full.sql` gave the space back to the table (60 MB -> 53 MB in my run), but the provisioned disk stayed the same (disks do not shrink by themselves).
10. Expired files: `node scripts/02-archive-month.mjs 2025-02 0` (keep 0 months), then `node scripts/04-delete-expired.mjs --dry-run` and `node scripts/04-delete-expired.mjs`. `03-find-in-archive.mjs` now says the tickets are gone for good.

## The app (`app/`)

1. Do steps 1-3 above (the app uses the same schema).
2. `cp app/config.example.js app/config.js`, fill in the URL and the publishable key.
3. `cd app && python3 -m http.server 8730 --bind 127.0.0.1`, open `http://127.0.0.1:8730/` and sign in as the staff demo user.

What it does: lists every table in `public` and every bucket with its size and the price per month if it were over the included amount (items under 1 MB are folded into "N more"), saves a label per item (used often / sometimes / to delete, delete after), shows the closed months older than 6 months, archives one month with the same steps as the script, finds a ticket in an archive, and deletes expired archive files. A user who is not staff sees their email, a sign-out button and a message, and nothing else.

Verified on 2026-12-11 on a Pro project from a clean copy: labels saved and kept after reload; one month archived; a ticket found in an archive; expired files deleted; the non-staff view; two tabs archiving the same month at the same time (one is refused and removes only its own file; one file remains, its hash matches the index). The check after the delete in `cold_delete_archived()` (`deleted <> p_row_count`) was tested separately on a local Postgres 17 in Docker with stand-ins for the roles, `auth.uid()` and `storage.objects`, not on the hosted project: a wrong count is refused; a ticket committed between the recount and the delete makes the call fail with `row count changed during the delete: 51 deleted, 50 in the file`, and the rows and the index row are rolled back; the normal path deletes and records the month.

## Cost

Prices from the Supabase pricing page and docs on 2026-12-11; check them again before you rely on them.

| Item | Included in Pro ($25/month and up) | Over that (Pro) | Free plan |
|---|---|---|---|
| Database disk | 8 GB | $0.125 / GB-month, billed on the **provisioned** size | 500 MB database, then read-only |
| Storage (files) | 100 GB | $0.0213 / GB-month | 1 GB |
| Egress (downloads) | 250 GB uncached + 250 GB cached | $0.09 / GB uncached, $0.03 / GB cached | 5 GB + 5 GB |

- Measured in my run: about 60 MB of database (53 MB after `VACUUM FULL`), 12 MB of attachments and a few MB of archive files, a few tens of MB of egress for the checks and searches. All of it inside the included amounts, so no extra charge.
- Calculated (not measured): per GB, the database disk costs about 6 times as much as Storage ($0.125 vs $0.0213). The difference only matters once you are past the included amounts.
- The disk grows by itself at 90% use (by 50%), at most 4 times in 24 hours, and does not shrink. With the Spend Cap on, the disk stops at 8 GB; disk overage is only billed with the cap off. Archiving keeps the disk from growing; it does not lower the bill right away.
- The app makes no polling calls. Opening it makes a few data API calls; an archive run downloads the month once for the check; a search downloads one archive file.
- The project I used was a Pro project on Micro compute ($0.01344/hour as shown in the dashboard) for a few hours.

## Security notes

- The scripts and the page use the **publishable key** and a signed-in demo user. Who can read or delete is decided only by the RLS policies and the checks inside the functions in `01-schema.sql`. Never use a `service_role` / secret key here.
- `cold_delete_archived()` is `SECURITY DEFINER`: it refuses non-staff, re-counts the rows, checks that the file exists in `cold-archive` and that the path is inside the month's folder, and only then deletes. After the delete it compares the number of deleted rows with the file again and raises (rolling back the delete and the index row) if they differ. It cannot prove that the file content is right: the script/page checks the SHA-256 before calling it.
- Both buckets are **private**. A user without access gets "Object not found" for a download, not "permission denied", so you cannot tell from the message whether a file exists.
- Deleting files with SQL (`delete from storage.objects`) is refused; delete files through the Storage API or the dashboard.
- `VACUUM FULL` locks the table for reads and writes while it runs.

## Not verified

- A same-count swap: one ticket of the month removed and another added between the export and the delete. The function compares counts, not row ids.
- Restoring an archived month back into the table (only search in the file was tried).
- Large tables (millions of rows, GBs): the time for export, check, delete and vacuum; `pg_repack` instead of `VACUUM FULL`.
- What happens to the bill after a disk grew by itself (I did not let the disk grow).
- The app on the Free plan, on phones, and with three or more people at once.

## Cleanup

1. Delete the files in `cold-archive` and `ticket-files` (Storage -> bucket -> select all -> Delete, or the Storage API).
2. Run `sql/howto/07-cleanup.sql`.
3. Delete the two empty buckets in the dashboard, and the demo users in Authentication -> Users.

## License

MIT (see [LICENSE](LICENSE)).
