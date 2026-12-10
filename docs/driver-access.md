# Driver access to blocked calls and cart delivery

Drivers use the [Blocked Call app](https://automation.collectivewaste.ca/cm-reporting/blocked-call) or the [Cart Delivery app](https://automation.collectivewaste.ca/cm-reporting/cart-delivery). Both links use the same driver sign-in and reopen the requested app. Drivers can switch apps using the links at the top. Microsoft accounts and driver names are not required for this flow. Submissions are labeled **Driver** by the server. The form removes names remembered by an earlier version and does not collect or save a personal name.

The eye button beside the password shows or hides the entered text. There is no minimum driver-password length; a blank configured password disables driver access.

For community searches, `fortmac` or `fort mac` finds **Fort McMurray**, which includes Gregoire Lake Estates and Draper. Their address and street choices include the original locality in parentheses to distinguish overlapping names and house numbers. Anzac, Conklin, Janvier, Fort McKay and Saprae Creek Estates remain separate choices. Saved reports and the source address catalogue retain their existing data.

**Find an address** searches the approved service addresses across all communities. Results show both the address and community; selecting one fills the community and pickup address, or the street name for a street blockage. Drivers can also choose the community first and use the existing location field. Editing a selected search invalidates its filled location until another listed result is chosen. The daily register includes a separate **Street address** column.

Pickup and street reports offer **Bin spacing**, **Obstruction**, **Bin not out**, and **OOPs**, with a description under each option explaining when to use it. Obstruction includes vehicles, fences, gates, and other access barriers; vehicle plates are optional. There is no Other option.

For **OOPs**, drivers may enter tag details or leave them blank. Any entered details appear in the review and are saved with the tag reason in reports. Existing reports retain their saved reasons.

On the first **Cart Delivery** screen, select the service address, enter or scan the RPC#, and choose **Bin recovered** or **Bin replaced**. Choose **Scan cart label** and center the printed RPC# in the frame. The scanner fills the RPC# and closes as soon as it reads the print confidently. If it cannot read the print, it tries the barcode on the same frame. The text reader starts loading while the driver enters the service address. Drivers can correct the number in the field. Select **Next** to take or upload a photo and submit. **Back** keeps the details and photo available for corrections.

## Test locally

Create or update the ignored `C:\Projects\CM-reporting\app\.env.local` with these local settings:

```dotenv
CM_AUTH_MODE=microsoft
NEXT_PUBLIC_BASE_PATH=/cm-reporting
CM_PUBLIC_ORIGIN=http://localhost:3000
CM_DRIVER_LOGIN_PASSWORD=<choose-a-private-local-password>
CM_GUEST_LOGIN_ENABLED=false
REPORT_EMAIL_ENABLED=false
CM_DATA_DIR=C:/Projects/CM-reporting/app/.local-data/driver-test
CM_LOCATION_CATALOGUE_PATH=C:/Projects/CM-reporting/app/data/service-locations.json
```

Choose a private password for local testing and a different password for the server. Existing environment variables in the PowerShell session take precedence over this file.

Start in PowerShell:

```powershell
Set-Location 'C:\Projects\CM-reporting\app'
npm.cmd run dev -- --port 3000
```

Dependencies are already installed in this checkout; use `npm.cmd ci` first on a fresh checkout. Open `http://localhost:3000/cm-reporting/blocked-call` and enter the local password. Select a community/location and reason, attach a photo, and submit without entering a name. Confirm the receipt, then sign out and confirm the password is required again. Opening `/cm-reporting/` with only a driver session should lead to the office sign-in page. The driver flow works without Entra credentials; office Microsoft sign-in still requires its configuration.

Reports, photos and sessions stay in `.local-data/driver-test`. Email is disabled for this configuration. Keep `CM_AUTH_MODE=microsoft` when checking that driver sessions cannot access office reporting. Use the exact localhost URL above so the form origin matches the configured origin. Stop the development process with Ctrl+C; restart it after changing the environment file.

## Server configuration

In the server's private `C:\inetpub\apps\Ronak\CM-Reporting\.env.production.local`, configure:

```dotenv
CM_AUTH_MODE=microsoft
CM_DRIVER_LOGIN_PASSWORD="<replace-with-your-private-driver-password>"
CM_GUEST_LOGIN_ENABLED=false
```

Replace the placeholder with a non-empty private password of at most 128 characters. Keep the Microsoft tenant, client ID, client secret and public origin configured for office access. Keep one entry per variable. If NSSM sets these variables in its service environment, update those values there because they take precedence over the file. No password is included in source control or sent to the browser.

The first installation requires deploying this updated code, building it, and restarting `CMReporting`; use the [reporting deployment procedure](reporting-update.md) once the code is available on the server. The Microsoft callback and IIS routing stay the same. After that initial deployment, changing only the driver password requires a service restart, without rebuilding:

```powershell
Restart-Service -Name CMReporting
Get-Service -Name CMReporting
```

Run those commands in an elevated PowerShell window on the application server.

## Access and session behavior

- The shared password has no scheduled expiry. Each browser keeps its own driver session in a persistent HttpOnly cookie scoped to CM Reporting. It survives closing the browser and service restarts, and expires at the next midnight in Edmonton. Signing out ends the session for both driver apps.
- Driver access permits location searches, cart scanning and submission of blocked calls and cart entries with photos. It does not grant dashboard, report-list, complaint, update, stored-photo download or export access. The driver receives only a submission receipt, including when retrying a submission.
- Blocked calls use the existing storage and email settings. Cart entries and their photos appear in the office Cart Delivery register.
- Office users can still create blocked calls from inside the dashboard using their Microsoft identity. The standalone `/blocked-call` page uses the driver password even if that browser also has an office session. The cookies are separate, and driver sign-out preserves an office session.
- An expired driver session offers password sign-in in a new tab so the unfinished report and photos remain in the original tab. After signing in, choose **Check sign-in** and retry submission.
- Ten unsuccessful attempts temporarily block password attempts for five minutes across users. The limit survives restarts and cannot be reset using forwarding headers. Successful sign-ins clear the failed-attempt counter so normal shift logins do not consume the allowance.
- Change the password and restart to reject sessions created with the old password. Clear `CM_DRIVER_LOGIN_PASSWORD` and restart to disable driver access entirely.
- `CM_GUEST_LOGIN_ENABLED` is the older temporary login for the entire app. Leave it `false` when office access should require Microsoft sign-in; it is independent of the driver password.

## Deployment verification

Use a private browser window with no Microsoft session. Open the driver URL, enter the password, complete a report with a photo, and verify the receipt. Confirm an office user can see that report labeled **Driver** and its photo. In the driver window, opening `/cm-reporting/` should ask for office sign-in, and the records, stored-photo and export APIs should reject the driver session. Confirm driver sign-out returns to the driver login page. Use the normal operational process for any live test report because notification emails may be enabled.
