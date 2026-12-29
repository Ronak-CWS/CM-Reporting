# Email reporting

Send blocked-call PDFs, blocked-call Excel workbooks and Exhibit 7 complaint workbooks in any combination. The daily schedule defaults to **5:00 p.m. Alberta Time**. Alberta keeps UTC−6 year-round as of November 1, 2026. Individual complaint submission notifications still follow `REPORT_EMAIL_ENABLED`. [Government of Alberta time guidance](https://www.alberta.ca/albertas-new-time-system-abt)

## Configure CWS WEB01

Install these settings in the private `.env.production.local` on **CWS WEB01**. The relay is authorized for that web server; a local-PC connection is not a valid delivery test.

```dotenv
REPORT_EMAIL_ENABLED=false
BLOCKED_CALL_EMAIL_TIME=17:00
REPORT_EMAIL_TO=rtandon@collectivewaste.ca
REPORT_EMAIL_CC=
REPORT_EMAIL_TEST_TO=rtandon@collectivewaste.ca
REPORT_EMAIL_TEST_CC=
SMTP_HOST=Smtp1.shivtek.ca
SMTP_PORT=25
SMTP_SECURE=false
SMTP_REQUIRE_TLS=false
SMTP_IGNORE_TLS=true
SMTP_AUTH_MODE=none
SMTP_USER=
SMTP_PASS=
EMAIL_FROM=notifications@collectivewaste.ca
EMAIL_TEST_FROM_OPTIONS=notifications@collectivewaste.ca,no-reply@collectivewaste.ca
```

`SMTP_AUTH_MODE=none` omits login and relies on IT's approval of the application server's source IP. IT must also permit both From addresses. Leave the username and password blank. Existing configurations without `SMTP_AUTH_MODE` continue to use login.

SmartLayer confirmed that TLS is intentionally disabled and not required for `smtp1`. This configuration explicitly disables both implicit TLS and STARTTLS, including automatic upgrades. Report contents and photos are unencrypted on the connection from CWS WEB01 to this relay. This is the supplied relay's approved configuration; it does not establish the encryption used on later delivery hops.

The app permits `SMTP_IGNORE_TLS=true` only with `SMTP_SECURE=false`, `SMTP_REQUIRE_TLS=false`, `SMTP_AUTH_MODE=none`, and port 25. It never transmits login credentials in this mode, including stale credentials left in another environment source. Other SMTP services retain the existing TLS defaults: set `SMTP_IGNORE_TLS=false` and use required STARTTLS or implicit TLS. Certificate verification remains enabled in TLS modes.

Install dependencies with `npm.cmd ci`, build with `npm.cmd run build`, and restart the CM Reporting service after applying code or environment changes. Update NSSM environment values too if it supplies these variables directly. The service entry point remains `scripts/start-server.mjs`.

## Preview and send manually

1. Sign in to the office dashboard on CWS WEB01 and open **Exports**.
2. Under **Email reporting → Send manually**, choose **Single date** or **Date range**. Both ends of a range are included. Counts and previews use the selected Edmonton dates.
3. Leave **To** blank to use `REPORT_EMAIL_TEST_TO` from the environment, or enter replacement recipients separated by commas or semicolons. Enter **CC** as needed; clear CC to send without copies. `REPORT_EMAIL_TEST_CC` optionally supplies initial manual CC, falling back to `REPORT_EMAIL_CC` if unset.
4. Choose the attachments and use their previews to download them for the selected dates. **Blocked-call PDF** and **Blocked-call Excel** include the saved call photos. **Complaints Excel** contains the complaints register. **Cart delivery Excel** contains the cart reference, Edmonton time, action, service address, community, RPC#, old bin RPC# when recorded, person who recorded the entry, and the cart photo. The same four choices are available under **Automatic attachments**.
5. Choose `notifications@collectivewaste.ca` or `no-reply@collectivewaste.ca` in **From**, then select **Send email manually**. One message goes to all To and CC recipients, with both lists visible. Its subject starts with `[CM Reporting]`, without a TEST label.
6. Check the inboxes and attachments. Relay acceptance alone does not prove inbox delivery.

Manual sending works while automatic delivery is off. Manual dates, recipients and attachment choices do not change automatic delivery. Sender options remain allowlisted in `EMAIL_TEST_FROM_OPTIONS`. The server validates addresses, removes duplicates across To and CC, limits the combined list to 100 recipients, and rejects invalid dates or empty format choices before sending. Office authentication and same-origin protection apply to sends and saved automatic settings; driver-only sessions cannot access either. A one-minute database-backed limit applies per reporting period and sender. If some recipients are rejected, the manual result identifies them; retry only those addresses to avoid sending accepted recipients another copy.

Manual sends and previews select the period’s records at request time. Automatic delivery selects its reporting period at the scheduled run. If the service resumes after the scheduled time on a selected day, it queues that day’s due email.

Manual and automatic emails include **Cart delivery Excel** only when at least one region has a cart entry for the selected dates. If that is the only selection and there are no entries, the app skips the email. You can still preview an empty cart workbook. Selected blocked-call and complaint reports are attached even when empty.

## Automatic send days and recipients

In **Exports → Email reporting → Automatic daily email**, use **Send on** to select **Weekday** (Monday through Friday), **Saturday** and **Sunday**. Choose at least one and select **Save automatic settings**. To pause all scheduled reports, turn off the switch. New and existing schedules default to weekdays and Saturday until you save a different selection. No environment change is required.

The worker checks the Alberta calendar day before queuing a report and again before sending. It skips unselected dates without creating a catch-up report. Pending retries pause until the next selected day. The schedule leaves rolling date ranges, manual sends and individual complaint notifications unchanged.

Automatic delivery initially uses `REPORT_EMAIL_ENABLED` (currently false). Use the **Automatic daily email** On/Off pill to save an override. **Save automatic settings** saves Automatic To, Automatic CC, the report period and the checked attachments. Enabling the switch also saves the displayed choices. Turning it off always works without saving unfinished recipient edits. Saved preferences live in `reports.sqlite` and survive service restarts. SMTP credentials stay in the environment. Before preferences are saved, automatic To/CC use `REPORT_EMAIL_TO` / optional `REPORT_EMAIL_CC`, and PDF is the default. Clearing automatic To restores its environment default; clearing CC removes copies.

Choose **Single date** to cover each send date, or **Rolling date range** to cover a number of calendar days ending on the send date. A seven-day report on December 1 covers November 25 through December 1. On December 2 it covers November 26 through December 2. Existing schedules retain their saved attachments and default to a single date. Individual complaint notifications use `REPORT_EMAIL_ENABLED`. The managed worker stays running while daily delivery is off so the pill works without a service restart. Switching off prevents new automatic sends and pauses queued daily emails; it cannot recall a message already handed to SMTP. Enabling after the scheduled time can send today's due report on the next worker tick.

The managed worker checks every 15 seconds. The managed service starts it. During local development, `npm.cmd run dev` serves the interface and manual sending, and `npm.cmd run email:worker` starts the separate scheduler. New daily batches save one message, its To/CC lists and attachment formats in SQLite. Retries retain the queued date range, recipients, attachments and complaint register values. Existing unsent individual blocked-call notifications are marked superseded when the daily worker runs; they are retained for audit and not sent alongside the daily report. Historical outbox entries created before grouped delivery retain their original recipient structure.

## PDF, Excel and photos

The combined PDF opens with a regional index showing the actual page range for Wood Buffalo and Southern Alberta. Each region with calls starts on its own page, and a region with no calls is listed on the index. The individual blocked-call download opens directly to the record.

The attached PDF uses a compact dated header, with each call's details on the left and photographs on the right. Short calls with one photo generally fit four per US Letter page; longer details and additional photos use more space. Each complete record is measured before placement and moves to the next page as one block if needed. Exceptionally long records use one taller page at the same readable text size, so no record, photo, caption or note is split or dropped. Manual reports use the saved fields when the office requests the email. Automatic reports keep the values, recipients and date range from the time the worker queues the email. Each message names its attachments and describes the issues covered by any blocked-call report.

Each Excel attachment has two worksheets, **Wood Buffalo** and **Southern Alberta**. On a blocked-call sheet, click a reference in the summary to jump to the call’s details and photos on that same sheet. The email covers both regions even when sent from a regional tab. Print areas, repeating headings and page breaks keep the printout compact. Both blocked-call formats use the same selection and saved fields. Multi-day Excel summaries show each call’s date and time. **Complaints Excel** uses the Exhibit 7 register, including the complaint description and resolution fields.

All selected files share one attachment allowance. The app reserves space for each finished file and uses the remaining bytes for the next. Both blocked-call formats embed the photos. If a multi-day email exceeds the limit, choose one blocked-call format or send one date at a time.

JPEG, PNG, WebP, GIF, and HEIC/HEIF uploads are converted to JPEG copies. Animated/multi-image files use their first image. Photos retain their aspect ratio and orientation. Copies use up to 1,600 pixels on the longest side; busy days start at an appropriate smaller size and can reduce as far as 384 pixels to fit the budget. Original evidence files are unchanged.

The shared PDF, Excel and total email-attachment allowance defaults to **20 MiB**, approximately 27.4 MiB after base64 encoding and line wrapping. No new environment setting is required. `REPORT_ATTACHMENT_MAX_MB` optionally sets an integer from 5 to 30 MiB; larger values are rejected. The maximum leaves room under smtp1's advertised 50,480,000-byte message limit, including MIME overhead. The receiving mailbox's own limit still applies. A 234-report/234-photo day now allocates about 83 KiB per image instead of the old 17 KiB. Size failures are reported separately from unreadable photos, and no records or images are silently dropped.

Missing or corrupt photos, or a day too large to fit after resizing, produce `EATTACHMENT`. No photos or reports are silently omitted. The automatic email stays pending for retry; the manual test reports the failure. Review the evidence and attachment size if this occurs. Individual record drawers also offer a PDF download with photos.

## Verification and retries

Run `npm.cmd run server:check` for configuration validation and `npm.cmd run email:check` on CWS WEB01 to check the SMTP connection using the configured authentication and encryption modes without sending mail. For smtp1 it should print `authentication: none; encryption: disabled (approved relay)`. The check cannot prove sender permission or inbox delivery.

`ETIMEDOUT` means a mail relay operation timed out. An SMTP greeting timeout happens before the app submits any recipients or attachments. Run the connection check on CWS WEB01 and give IT the time of the attempt so they can check the relay logs and the web server’s network access. `ETLS` identifies a TLS failure and `EENVELOPE` indicates a sender or recipient refusal.

For `EATTACHMENT` or a failed report preview, run `npm.cmd run report:check` from the application directory on CWS WEB01. It loads the production environment and opens `reports.sqlite` read-only. It checks today's Edmonton report selection, the PDF engine/font, every saved photo, and the complete PDF against the shared attachment allowance. It sends no email, does not change records/photos or the outbox, and does not enable automatic delivery. Output includes the attachment allowance and per-image budget, and identifies the failing stage and photo number. It shows at most 20 issue examples along with the total issue count; it still checks every selected photo. Diagnostic errors can include private file paths; the check does not print SMTP credentials or contact SMTP.

The CLI preserves the underlying error that the browser's generic response intentionally hides. If it passes as an administrator while the service preview fails, compare the CMReporting service account's file permissions, working directory and `CM_DATA_DIR` with that command's environment. After pulling this diagnostic, no rebuild or service restart is needed to run the command itself.

### Relay diagnostic observed on 2026-11-12

The CWS WEB01 diagnostic connected to `Smtp1.shivtek.ca:25`. Its EHLO response advertised `SIZE 50480000`, `AUTH LOGIN`, and `HELP`, with no `STARTTLS`. A separate STARTTLS attempt returned `503 Bad sequence of commands` before any TLS handshake or certificate check. An unencrypted connection-only probe completed without login; it did not send a message or establish permission to use either sender address.

SmartLayer's supplied email confirms the lack of TLS is intentional. The presence of `AUTH LOGIN` advertises an available login method; it does not establish whether this application's source IP must authenticate. `email:check` prints the effective host, port, login mode and encryption mode without exposing credentials, making old environment overrides visible. Process/service environment values take precedence over environment files, so clear earlier PowerShell overrides or update them before checking the production file.

Automatic delivery retries begin after 30 seconds and increase to one hour. Failures do not roll back saved reports. Worker leases expire after five minutes. SMTP-accepted recipients are marked separately, preventing another send to an already accepted recipient during a retry. A crash after SMTP acceptance but before the database update can still produce a duplicate.

Back up `reports.sqlite` and uploaded photos together. Review pending notifications with automatic delivery off before running a restored backup. Running `npm.cmd run email:worker -- --once` with sending enabled queues today's due report and sends pending messages; it is not a connection-only test.
