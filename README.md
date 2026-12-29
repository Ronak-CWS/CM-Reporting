# CM Reporting

Private operations reporting for C9 and Wood Buffalo. The app now uses **SQLite records and a private photo folder on the company Windows server**. See [Windows server setup](docs/windows-server.md) for installation, access configuration, backups and restoration.

## Microsoft sign-in

Login now uses company Microsoft accounts through single-tenant Entra SSO. [Microsoft SSO setup](docs/microsoft-sso.md) lists SmartLayer's exact settings, scopes, employee assignments and callbacks. Production URL: `https://automation.collectivewaste.ca/cm-reporting/`.

Copy `.env.example` to a private environment file and configure the dedicated CM Reporting registration and a new client secret. The template contains the company tenant ID but leaves the client ID and secret blank. Microsoft mode is the default and unconfigured access fails closed. Local UI work without Entra requires explicit `CM_AUTH_MODE=development`, which production rejects. IIS installation and real employee sign-in remain deployment checks.

Office access requires the configured company tenant and tenant-member claim. A custom app role is checked only when `CM_ENTRA_REQUIRED_ROLE` is explicitly set; leave it blank for all tenant members. Every data handler protects records, photos, address searches and exports. Microsoft sessions persist across restarts and expire seven days after sign-in; activity does not extend them, and logout revokes the current session. Expired sessions offer sign-in in a separate tab to preserve the current form. Drivers can use their separate password to search service addresses, scan cart labels and submit blocked calls and cart movements.

Temporary password-based guest access can be enabled while Microsoft sign-in issues are resolved. It uses the existing `CM_GUEST_LOGIN_PASSWORD`, `CM_GUEST_LOGIN_ENABLED=true`, and a future `CM_GUEST_LOGIN_EXPIRES_AT`. Guest sessions last at most one hour and users must sign in again after restoring access. See [temporary guest access](docs/guest-testing.md) for deployment instructions. Microsoft sessions and saved reports are preserved.

## Driver workflow

- Drivers open `/cm-reporting/blocked-call` or `/cm-reporting/cart-delivery` and sign in with the shared `CM_DRIVER_LOGIN_PASSWORD`. Both apps use one persistent, private cookie that expires at the next Edmonton midnight. Closing and reopening the same browser preserves the sign-in until then. See [driver access](docs/driver-access.md) for setup. Keep temporary guest login disabled for Microsoft-only office access.
- The driver **Cart Delivery** app starts with **Bin delivered** or **Bin replaced**. For a delivery, enter or scan the delivered bin’s RPC#. For a replacement, enter the old bin’s RPC# if available, then the new bin’s RPC#. Select the service address, choose **Next**, and take or upload a cart photo to submit. The office can search the cart register by either RPC#.
- The standalone driver form does not ask for or remember a name. The server records new driver submissions under Driver with Recycling as the service. The form inside the office dashboard continues to use the signed-in account name. Driver submissions and photos use the same private storage as office entries. Blocked calls follow the existing notification schedule. Register, export and saved-photo access require an office session. See [local driver testing](docs/driver-access.md#test-locally) for the local environment and startup commands.
- Back, the visited step buttons and the review Edit actions let drivers revisit answers and return to review with their photos, notes and route intact. Changes to the blockage type or community clear dependent selections and must be completed before submission.
- Drivers search for a pickup address or street across both regions. Each option shows its community. The server checks the selected community and location before saving.
- Both pickup and street reports offer exactly four reasons: **Bin spacing**, **Obstruction**, **Bin not out**, and **OOPs**. Each option explains when to use it. There is no Other option or additional reason list.
- Obstruction covers vehicles, fences, locked gates, snowbanks, construction materials and similar access barriers. Vehicle plates are optional and can be entered separately for multiple vehicles; supplied plates are validated. OOPs tag details are optional. New submissions must use one of the four reasons; saved reports keep their original reasons.
- Take photo and the empty photo area request the native rear camera on phones and open an in-app camera preview on desktops. Gallery upload remains separate. HTTPS or localhost and camera permission are required. The actual native handoff still needs a check on the drivers' phones.
- At least one photo is required: up to 6 photos, 10 MB each and 30 MB total. Original JPG, PNG, WebP, GIF and HEIC/HEIF files remain downloadable. HEIC preview depends on browser support.
- The sidebar collapses on desktop and mobile. Desktop collapse retains accessible navigation icons. The expanded sidebar displays the Collective Waste Solutions and Circular Materials logos.

Select a service address when logging a complaint, blocked call, or cart delivery. Its registered community assigns it to **Wood Buffalo** or **Southern Alberta**. For an unlisted complaint address, enter the full street address followed by a comma and its registered community. The dashboard and registers have a tab for each region. Older entries use their registered community, and Fort McMurray fleet camera imports appear under Wood Buffalo.

Reports receive an automatic Mountain-time timestamp and open status. Office staff can click a field in a saved complaint or blocked call, correct it and select **Save changes**. They can review photos, record resolutions and export formatted daily or Exhibit 7 Excel workbooks (`.xlsx`), with CSV also available. Each Excel workbook contains a **Wood Buffalo** sheet and a **Southern Alberta** sheet for the selected dates. CSV downloads cover both regions using the existing register columns. Workbooks include reference numbers, readable date/time cells, wrapped text, alternating rows, filterable headers and a frozen reference column. Exports contain every matching record, independent of the register's loaded pages, and link to photos rather than embedding image bytes.

The registers load the newest 50 records first and fetch another 50 when scrolling near the end; a Load 50 more control is also available. Search runs against all saved records, including references and addresses. Status, priority and date filters combine before pagination. Select a single date or a range: ranges must start before they end, today is allowed, future dates are rejected, and both endpoints are included using America/Edmonton report dates. Dashboard counts include all matching records in the selected region.

Complaint customer names and contact information are optional; customer addresses remain required and are shown in the register. The employee name still defaults to the signed-in account.

## Nightly Geotab blocked calls

The managed Windows service imports **Camera Button Pressed** and **Camera test w/ Aux trigger** for five Fort McMurray assets: **ASL-047, ASL-048, ASL-051, ASL-052, and ASL-053**. It checks the exact Geotab asset name before adding the event to the register or downloading evidence. It matches the MyGeotab exception ID and truck to the camera event and saves the original road and extension-3 side snapshots in the existing private photo store. It retries incomplete pairs on subsequent nights. Dispatch can edit the resulting record in the register.

Set `CM_GEOTAB_DATABASE`, `CM_GEOTAB_USERNAME`, and `CM_GEOTAB_PASSWORD` in the server's private environment. Use a MyGeotab account scoped to the intended fleet with access to the two rules, exceptions, assigned drivers, GPS, reverse geocoding, and recorded camera media. Configure both rules to capture snapshots from **road** and **auxiliary_3**. Before enabling cleanup, test a known service date with `npm.cmd run geotab:check -- --date 2026-12-09 --asset ASL-051`. It reads one photo pair per rule into memory and reports which views it verified. The first nightly run checks the retained service dates. For camera API details see [Geotab event recordings](https://developers.geotab.com/video/rest-api/index.html#videoMygCameraEventRecording).

Both Geotab triggers automatically create blocked calls with the reason **Placement** as soon as the road and Extension 3 photos are available. Dispatch can review both photos and edit the reason. To opt into side-camera classification later, set `CM_GEOTAB_VISION_ENABLED=true` and `CM_GEOTAB_VISION_MODEL` to an installed Ollama vision model. In that mode, unclear photos still receive Placement. Event GPS and time come from Geotab. The register marks addresses that need verification. A truck ID is kept in the notes independently of the service route.

**Open and in-progress blocked calls from previous weeks close automatically when Monday begins in Edmonton.** The reporting server checks at startup and within a minute of the weekly rollover. If it was offline, it catches up on restart. A call dated Monday belongs to the new week. A Geotab event that arrives after its reporting week is created as resolved. The weekly close covers manual and imported blocked calls and runs independently of the camera sync and report email schedules.

To activate the nightly Geotab import, set `CM_BLOCKED_CALL_NIGHTLY_ENABLED=true` and restart the reporting service. It runs at **01:00 America/Edmonton** by default. Set `CM_BLOCKED_CALL_NIGHTLY_TIME` to change the time. A restart after the scheduled time catches up. The service log reports imported calls, missing evidence, calls assigned Placement, resolutions and deletions. Pending event IDs and missing views are recorded in SQLite in `geotab_blocked_events`.

## Blocked-call and complaint retention

| Register | Enable automatic deletion | Calendar days to keep |
| --- | --- | --- |
| Manual and imported blocked calls | `CM_BLOCKED_CALL_AUTO_DELETE_ENABLED=false` | `CM_BLOCKED_CALL_RETENTION_DAYS=7` |
| Complaints | `CM_COMPLAINT_AUTO_DELETE_ENABLED=false` | `CM_COMPLAINT_RETENTION_DAYS=30` |

Set a register's switch to `true` and restart the reporting service to enable its nightly cleanup. Both switches default to `false`. The cutoff uses the date of the incident in Edmonton and includes today. For example, on December 10 the seven-day window keeps December 4–10 and the 30-day window keeps November 11–December 10. Use a positive whole number for each window. An invalid value pauses deletion for that register.

Cleanup runs at `CM_BLOCKED_CALL_NIGHTLY_TIME` even with the Geotab import disabled. It removes expired entries, their original photos and their data in stored email reports. Entries in an active email delivery wait for a retry. Switching deletion off also pauses pending photo removals for that register. Weekly blocked-call closure runs independently.

## Email notifications

Under **Exports → Email reporting**, choose a single date or an inclusive date range. Select any combination of **Blocked-call PDF**, **Blocked-call Excel**, **Complaints Excel** and **Cart delivery Excel**. The cart workbook includes the action, location, RPC#, old bin RPC# when recorded, person who recorded the entry, Edmonton time and the saved cart photo. Selected files go in one email to the specified To and CC recipients. Manual and automatic emails omit empty cart workbooks and skip the email if no other attachment is selected.

Under **Automatic daily email → Send on**, choose **Weekday** (Monday through Friday), **Saturday** or **Sunday** in any combination. Weekday and Saturday are selected by default. The scheduled report runs at the configured Alberta time (5:00 PM by default) and covers the send date or the selected number of calendar days ending on that date. Manual sends are available every day. [Email setup and delivery](docs/email-notifications.md).

Notifications are committed with each report in a durable SQLite outbox, so SMTP outages do not lose submissions. The managed production start script runs the delivery worker and retries failures. Status edits do not send another submission email. Daily scheduled CSV delivery remains separate and is not enabled.

Failed submissions retain the draft and photos while the page stays open; this is not an offline queue. Standalone driver submissions use the generic Driver label; submissions from the office dashboard use the signed-in account.

## Approved address catalogue

The import starts with the reviewed **24 September 2026** baseline:

| Source | Service records | Coverage checked |
| --- | ---: | --- |
| C9 | 17,956 | Parkland 32-unit expansion; all 386 Brooks additions; Enchant and Hays Service Address sheets |
| Wood Buffalo | 19,458 | All 19,273 Customers.xlsx source rows accounted for, plus approved rural services |
| Combined | 37,414 | 39,676 community/address choices across 35 community options |

The **9 November 2026** refresh adds **112 addresses** from the current Southern Alberta master and the supplied Meadow Lake list, plus **13 matching Crowsnest town choices**. The catalogue now has **39,801 choices** across the same 35 source communities. The additions include all 57 Meadow Lake addresses, including 37 Meadow Lake Gate E even though its map location is unconfirmed. Wood Buffalo's 5 November release reconciles to the existing 19,458 service records with no address additions. As requested, this is an additions-only update: older choices remain, and Rejected rows in the newer master cannot add addresses. Every addition and its source ID are recorded under `addressRefresh` in the audit.

Identical choices within a community are collapsed; distinct units are retained. C9 matches the authoritative final workbook table rows, excluding leftover review cells outside the tables and the original Magrath `123 123` template row. Reviewed corrections and source hashes are recorded in the audit. No source workbooks or geocodes are changed.

Blairmore, Coleman, Frank and Hillcrest retain their original workbook community names and matching addresses. The existing Crowsnest Pass group remains available, with 2,422 choices also offered under the individual towns. New Crowsnest addresses use the town named in the current master's Area column; existing workbook town assignments are preserved. The importer checks every source community against the generated list, including Enchant/Hays service-address additions and Wood Buffalo rural localities; the only spelling normalization is Beaver Mine to Beaver Mines.

Community searches group Gregoire Lake Estates and Draper under Fort McMurray; `fortmac` and `fort mac` find that choice. Their locations include the original locality in parentheses to distinguish overlapping addresses and streets. Anzac, Conklin, Janvier, Fort McKay and Saprae Creek Estates remain separate. This produces 33 selectable communities from the 35 source communities without changing the source catalogue or previously saved reports.

The reviewed generated files `data/service-locations.json` and `data/service-locations-audit.json` are tracked in this private repository and arrive with `git clone` or `git pull`. During server installation, copy both from the checkout into `CM_DATA_DIR` using the [Windows server setup instructions](docs/windows-server.md). A separate RDP transfer is no longer needed. Reproduce the snapshot using Python's standard library:

```powershell
python scripts/build-service-catalogue.py --source-root 'C:\Projects\Routing\ODA Data Generation'
```

The importer checks counts, lineage, additions and final workbook coverage before replacing the catalogue. Future source updates must update the reviewed source references and reconciliation checks; it does not guess the latest source from modification times.

Development reads `data/service-locations.json`; production reads `CM_DATA_DIR\service-locations.json`. Override with `CM_LOCATION_CATALOGUE_PATH` if needed. Atomic replacements reload without a rebuild. Missing or invalid lists reject new blocked-call submissions. Mailing addresses and test fixtures never seed the catalogue.

The protected `/api/locations` endpoint accepts `kind=community|address|street`, `q`, and `community` for address/street searches. It returns at most 25 matches and indicates whether more exist. The full catalogue is not bundled into browser JavaScript.

Blocked calls and complaint address suggestions read this same catalogue. Complaints can also accept a manually entered address when no listed address matches; blocked calls continue to require a selected service location.

To install this update on CWS WEB01, follow [Deploy the November address update](docs/address-catalogue-update.md). The included catalogue installer checks the configured destination, preserves existing choices and backs up the installed catalogue before replacement.

## Storage

SQLite stores reports, reasons, plates, filenames, media types, sizes and relative photo paths in `reports.sqlite`. Original image bytes are ordinary files under `photos\reports\<report-id>\<photo-id>.<extension>` in the private data folder. Protected record/photo endpoints serve downloads; files are never placed in `public`.

The SQLite adapter enables WAL, foreign keys and transactional writes. Photos are flushed before the report transaction commits. Failed uploads remove their attempted files; unchanged retries reuse the submission ID. A process crash before commit can leave an unreferenced file. Backups copy only database-referenced photos and never automatically delete live originals.

Production requires a persistent local-disk directory outside the app, an HTTPS origin and an IIS reverse proxy. The listener binds to `127.0.0.1`. Development defaults to `.local-data`. D1/R2 are no longer used by the runtime. Legacy Sites/Vite configuration remains historical scaffolding, not a supported launch path. **Existing hosted records and photos have not been migrated.**

The backup command snapshots SQLite, copies its referenced originals and catalogue, and verifies integrity, sizes and SHA-256 hashes. Server setup and restore commands are in the linked guide.

## Commands and verification

Use Node **24.15 or later**, from `C:\Projects\CM-reporting\app`:

```powershell
npm.cmd run dev
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

After the development server prints **Ready**, open the [local office app](http://localhost:3000/cm-reporting/), [local Blocked Call app](http://localhost:3000/cm-reporting/blocked-call), or [local Cart Delivery app](http://localhost:3000/cm-reporting/cart-delivery) when using the configured `/cm-reporting` base path. Production uses `npm.cmd start` after the server setup. Tests and builds do not start a server.

Tests cover selection-only locations, plate/reason requirements, camera interactions, SQLite restart persistence, original downloads, upload cleanup, retries, transaction rollback, complaints/exports, backup reopening, private paths and production access checks. They use temporary storage and fixture catalogues. Camera APIs are mocked; physical-device and server-gateway validation remain deployment checks.

References: [SQLite deployment guidance](https://www.sqlite.org/whentouse.html), [SQLite WAL](https://www.sqlite.org/wal.html), [Next.js self-hosting](https://nextjs.org/docs/app/guides/self-hosting), [native camera capture](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/capture).
