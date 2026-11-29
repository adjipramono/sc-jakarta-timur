# Scooter Jam · Service Admin

A static admin app for SC Jakarta Timur transactions. Each menu is its own page:

| File | Page |
|---|---|
| `index.html` | Sign in + connect the sheet |
| `dashboard.html` | Dashboard (sales, items, mechanics, due list) |
| `new.html` | New transaction |
| `open.html` | Open transactions |
| `transactions.html` | Transactions by date (`?date=YYYY-MM-DD`) |
| `edit.html` | Edit one transaction (`?id=221&from=open`) |
| `customers.html` | Customer list: search by name, phone or plate; sort by recent visit, name or spend |
| `customer.html` | One customer (`?id=12`): edit name/phone, vehicles and WhatsApp opt-in, add vehicles, service history |
| `invoice.html` | Invoice PDF for a Completed transaction (`?id=13`): preview, Download PDF, Share PDF (phones), WhatsApp customer |
| `settings.html` | Shop details for invoices (gear icon in the header), stored in the sheet's **Settings** tab |
| `vendor/` | jsPDF (MIT) and Barlow fonts (SIL OFL) used to make invoice PDFs in the browser. Upload this folder too |
| `app.js`, `app.css` | Shared code and styles used by every page |

It has no server: the browser signs in with Google and reads/writes the Google Sheet
directly through the Google Sheets API. Only Google accounts that the sheet is shared
with (as Editor) can read or change data.

Nothing secret is in this repo. The OAuth Client ID is public by design, and the sheet
link is typed in by the admin, not stored in the code.

## One-time setup

### 1. Google Cloud (free)
1. Go to https://console.cloud.google.com and create a project, e.g. `Scooter Jam Admin`.
2. **APIs & Services → Library** → search **Google Sheets API** → **Enable**.
3. **Google Auth Platform** (OAuth consent screen):
   - Branding: app name `Scooter Jam Admin`, your support email.
   - Audience: **External**, publishing status **Testing**. Under **Test users**, add every admin's Gmail.
   - Data access: add the scope `https://www.googleapis.com/auth/spreadsheets`.
4. **Clients → Create client** → type **Web application**.
   - **Authorized JavaScript origins**: `https://<your-github-username>.github.io`
     (add your custom domain too if you use one). No redirect URI is needed.
5. Copy the **Client ID** (ends with `.apps.googleusercontent.com`).

### 2. Put the Client ID in the app
Open `app.js`, find `const CLIENT_ID = '...'` and paste yours.

### 3. Publish on GitHub Pages (free)
1. Create a repository (public), upload all the files above (and this README) to the root.
2. **Settings → Pages → Build and deployment → Deploy from a branch** → `main` / `/ (root)` → Save.
3. After a minute the app is live at `https://<username>.github.io/<repo>/`.

### 4. Sheet sharing
- Sheet **Share → General access: Restricted**.
- Add each admin as **Editor**. Removing someone from the sheet removes their access to the app.

## Daily use
1. Open the app link, paste the sheet link once (it is remembered on that device), tap **Sign in with Google**.
2. Google may say "Google hasn't verified this app": tap **Continue** (expected for a private app in Testing mode).
3. Sign-in is kept for the browser tab and lasts about an hour; when it expires a yellow bar appears. Tap **Sign in again** and repeat the last action. Nothing you typed is lost. Opening the app in a new tab asks you to sign in again.
4. Browser Back/Forward work between pages. The edit page has a ✕ Close button, and warns before throwing away unsaved changes. A half-filled New form is kept as a draft while you visit other pages.
5. On a phone: browser menu → **Add to Home Screen**.

## Notes
- Columns are matched by **header name**. Columns can be moved, but keep header text unchanged.
- Invoices: A5 PDF made in the browser, number = prefix / year / month / transaction ID (e.g. INV/SJ-JT/2026/11/0013). Shop name, address, phone, WhatsApp, Instagram, bank account, notes and language (Indonesian/English) come from **Settings**. The **Settings** tab (Key | Value | Description) is created automatically the first time settings are saved.
- Tabs required: Transaction, Service, Customer, Customer Vehicle, Vehicle Type, Machine Type, Mechanic, Service Type.
- Discounts are per service line: Service tab columns **Discount** (fraction, shown as %) and **Price After Discount** (formula). Transaction totals are formulas over its lines.
- Transactions, services, customers and vehicles are read fresh on every page. Lookup tabs (types, mechanics, service list) are cached for 10 minutes per browser tab; **Refresh** reloads everything.
- New rows are written to the first empty row (by column A) of each tab.
- There is no server-side lock: if two admins save at the exact same moment, the app warns if a transaction ID got duplicated.