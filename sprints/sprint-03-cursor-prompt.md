# Sprint 3 — Auth, First-Time Setup Wizard & Login
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 3. Sprints 1 and 2 are complete — the Electron shell, Express server, React app shell with sidebar and top bar, SQLite database, Drizzle ORM schema with all tables, indexes, seed data, and TypeScript types are all in place.

In this sprint your job is to build the complete authentication system and the first-time setup wizard. This includes the app launch check that determines whether to show the setup wizard or the login screen, the three-step first-time setup wizard that collects restaurant configuration and creates the Admin account, the standard username and password login screen, the PIN-based quick login screen, JWT token management, bcrypt password hashing, the auth middleware that protects all API routes, and the Zustand auth store that drives permission-based UI rendering on the frontend.

After this sprint, a user opening the app for the first time will be guided through setup, and on all subsequent launches they will see the login screen and can authenticate to access the application.

Read this entire prompt carefully before writing anything. Auth is security-critical. Every rule described here must be implemented exactly as specified.

---

## App Launch Flow

Every time the Electron app starts, before rendering any UI, the frontend must make a request to check whether the first-time setup has been completed. This check reads the setup_complete flag from the outlet_config table.

Create a GET endpoint at the path /api/setup/status that reads the outlet_config table. If no row exists in outlet_config or if the setup_complete value is 0, the response should indicate that setup is not complete. If setup_complete is 1, the response should indicate that setup is complete.

On the frontend, when the React app first loads, it should call this endpoint before rendering anything meaningful. While the check is in progress, display a simple full-screen loading state using the page background color with a centered loading spinner using the accent color. Once the response arrives, route the user to one of two places:

If setup is not complete, navigate to the first-time setup wizard. The setup wizard must not be accessible by navigating to the login route directly — if a user somehow lands on the login route when setup is not complete, redirect them to the wizard.

If setup is complete, navigate to the login screen. The setup wizard route must not be accessible after setup is complete — if a user somehow navigates to the wizard route after setup is done, redirect them to login immediately.

---

## First-Time Setup Wizard

The setup wizard is a three-step flow displayed as a full-screen experience using the page background color. It should feel clean and professional, not cramped. Use the card background color for the wizard container. Show a step indicator at the top that displays three steps and highlights the current active step using the accent color. Completed steps should show a checkmark. The wizard container should be centered on screen and should be wide enough to be comfortable on a 1280px wide window.

The wizard is a one-time experience. Once completed and setup_complete is set to 1 in outlet_config, this wizard is permanently inaccessible. Do not add a "back to setup" option anywhere in the app.

### Step 1 — Shop Details

This step collects the fundamental identity and configuration of the restaurant.

The fields on this step are:

Shop Name — a text input, required, no default value. The admin must type the restaurant's name.

Outlet Type — a selector with exactly three options: Dine-in, QSR (Quick Service Restaurant), and Cloud Kitchen. Required, no default selection. The admin must explicitly choose. Display brief descriptions under each option explaining what it means: Dine-in means the restaurant serves customers at tables, QSR means counter-based service with no table assignments, Cloud Kitchen means delivery and takeaway only with no dine-in.

Currency — a dropdown selector. Pre-populate it with common currencies: Indian Rupee (₹ — INR), US Dollar ($ — USD), Euro (€ — EUR), British Pound (£ — GBP), UAE Dirham (AED), Singapore Dollar (SGD). Required, no default. The admin must select.

Timezone — a searchable dropdown. Pre-populate with major timezones including at minimum all Indian timezones and major international ones. Required, no default. For Indian restaurants the most common will be Asia/Kolkata (IST +05:30). Display the timezone name and UTC offset together.

All four fields are required. The Next button is disabled until all four are filled. Show inline validation errors in the red color when the user tries to proceed with empty fields.

### Step 2 — Admin Account

This step creates the primary Admin user account. This account will have the Admin role which has all permissions.

The fields on this step are:

Full Name — text input, required. This is the display name shown in the UI.

Username — text input, required. This will be used for login. Must be at least 4 characters. Must contain only alphanumeric characters and underscores. Must be unique — since this is the first user being created, uniqueness is guaranteed, but still enforce the format rules with inline validation.

Password — password input with a show/hide toggle, required. Minimum 8 characters. Must contain at least one uppercase letter, one lowercase letter, and one number. Show a password strength indicator below the field using colored segments: red for weak (less than 8 chars), amber for fair (8+ chars but missing some character types), green for strong (meets all requirements).

Confirm Password — password input with a show/hide toggle, required. Must exactly match the Password field. Show an inline error immediately if the two fields do not match.

All fields are required. The Next button is disabled until all fields are valid. Show inline validation errors clearly using the red color.

### Step 3 — Billing Preferences

This step configures how tax and billing will work. All fields here are optional and have sensible defaults, but the admin should understand what each setting means.

The fields on this step are:

GSTIN (GST Identification Number) — text input, optional. If entered, must match the standard Indian GSTIN format: exactly 15 characters, starts with 2 digits (state code), followed by 10 alphanumeric characters of a PAN number, followed by 1 digit entity number, followed by Z, followed by 1 alphanumeric check digit. Show inline validation in real time as the user types. If invalid format, show an error in red. If valid, show a green checkmark. Leave empty if the restaurant is not GST registered.

FSSAI License Number — text input, optional. 14-digit numeric string. If entered, validate that it is exactly 14 digits. Show inline validation.

GST Rate — a numeric input or slider, optional, default is 5. The value must be between 0 and 18 inclusive. Show the current value prominently. Explain that this rate applies to all taxable items. Store this value multiplied by 100 (so 5% is stored as 500 in the gst_rate column of outlet_config).

Tax Display Mode — a toggle or radio selector with two options: Exclusive (default) meaning tax is shown as a separate line on the invoice, and Inclusive meaning the displayed price already includes tax. Show a brief explanation of each option.

Tax Calculation Mode — a toggle or radio selector with two options: Tax on Discounted Total (default) meaning discounts are applied first and then tax is calculated on the discounted amount, and Tax on Subtotal meaning tax is calculated on the full subtotal before any discount is applied. Show a brief explanation of each option with a small example to help the admin understand.

All fields here are optional. The Complete Setup button is always enabled on this step (since all fields have defaults). However, if the admin has entered GSTIN or FSSAI and the format is invalid, the Complete Setup button must be disabled with an explanation.

### Wizard Completion

When the admin clicks Complete Setup on Step 3, the frontend should submit all collected data to a POST endpoint at /api/setup/complete.

This endpoint must perform the following operations in a single database transaction so that if anything fails, nothing is partially saved:

Insert a new row into outlet_config with all the shop details from Step 1, the tax settings from Step 3, a newly generated UUID as the branch_id, and setup_complete set to 1.

Hash the admin's password using bcrypt with a cost factor of 12.

Insert the new admin user into the users table with the hashed password and role_id pointing to the Admin role (which was seeded in Sprint 2).

Set setup_complete to 1 in the outlet_config row (this is already handled by the insert, but make it explicit).

If the transaction succeeds, return a success response. The frontend should then redirect the user to the login screen automatically with a brief success message such as "Setup complete. Please log in to continue."

If the transaction fails for any reason, return a meaningful error and do not partially save anything.

After setup completes, the setup wizard route must become permanently inaccessible. The /api/setup/status endpoint will now return setup_complete as 1, and the frontend routing logic will redirect away from the wizard on every subsequent launch.

---

## Login Screen

The login screen is a full-screen centered layout using the page background color with a card-style login form in the center. The card should use the card background color. At the top of the card show the khaani-peeni app name in the accent color with a suitable icon. Below it show the tagline "Restaurant POS System" in the muted text color.

The login screen has two modes accessible via two tabs at the top of the card: a Password Login tab and a PIN Login tab. The Password Login tab is active by default.

### Password Login

The password login form has the following fields:

Username — text input with a user icon inside the input field on the left. Placeholder text: "Enter your username". Auto-focus this field when the screen loads.

Password — password input with a lock icon inside the input on the left and a show/hide toggle button on the right. Placeholder text: "Enter your password".

A Login button styled with the accent color background and white text. Full width of the form. Show a loading spinner inside the button while the login request is in progress and disable it to prevent double submission.

Below the button, show a link or small button that says "Use PIN Login" which switches to the PIN login tab.

On form submission, call POST /api/auth/login with the username and password. Handle the following response cases:

If successful, store the JWT token and user data in the Zustand auth store, store the token in localStorage for persistence across app reloads, and navigate to the Dashboard page.

If the credentials are wrong, show an error message below the form in the red color: "Invalid username or password. Please try again."

If the account is deactivated, show: "This account has been deactivated. Please contact your administrator."

If a network or server error occurs, show: "Something went wrong. Please try again."

Do not show which specific field is wrong (username vs password) for security reasons. Always show a generic credential error.

### PIN Login

The PIN login screen is designed for fast staff login during busy service. It shows a different UI:

At the top, show a prompt: "Select your name to continue."

Display a scrollable grid or list of all active staff members. Each staff member is shown as a card with their name and role badge. Staff cards use the card background color. On hover, cards brighten slightly. The Admin account should appear in this list too.

When a staff member card is tapped or clicked, the view transitions to a PIN entry view. Show the selected staff member's name and role at the top. Below it show a PIN pad — a numeric keypad layout with digits 0 through 9, a backspace button, and a Login button. Show the entered PIN as dots (hidden) above the keypad, up to 6 dots. The PIN can be 4 to 6 digits.

When the Login button is tapped on the PIN pad, call POST /api/auth/pin-login with the user_id of the selected staff member and the entered PIN.

If the PIN is correct, authenticate the same way as password login — store the JWT, navigate to Dashboard.

If the PIN is wrong, clear the entered dots, show a brief shake animation on the PIN display, and show an error message: "Incorrect PIN. Please try again."

If the selected staff member has no PIN configured, show a message: "No PIN set up for this account. Please use password login."

Add a "Back" button on the PIN entry view to return to the staff member selection grid.

---

## Backend: Authentication API Endpoints

### POST /api/auth/login

Accepts a JSON body with username and password fields.

Look up the user by username in the users table. If not found, return a 401 error with a generic message.

Check if is_active is 1. If the account is deactivated, return a 401 with a deactivation message.

Use bcrypt to compare the submitted password against the stored password_hash. If they do not match, return a 401 with a generic credential error. Never reveal which field was wrong.

If credentials are valid, generate a JWT token with the following payload: user id, username, role id, and an array of all permission flags granted to this user's role (fetched from role_permissions where granted = 1). Set the token expiry to 24 hours.

Store the JWT secret in Electron's safeStorage API. The secret must be retrieved from safeStorage every time a token is signed or verified — never hardcode it or store it in plain text in any file. On first launch (if no secret exists in safeStorage), generate a cryptographically random 64-character secret and store it.

Hash the JWT token using SHA-256 and insert a new row into the sessions table with the user_id, token_hash, and expires_at set to 24 hours from now.

Return a JSON response with the JWT token, the user's profile (id, name, username, role name), and the full array of permission flags.

### POST /api/auth/pin-login

Accepts user_id and pin in the request body.

Look up the user by id. Check is_active. If the user has no pin set (pin column is null or empty), return an appropriate error.

Compare the submitted PIN against the stored pin value. PINs are stored as plain text in v1 (they are short numeric codes, not passwords, and are used for quick access during service — not for admin-level security).

If the PIN matches, generate a short-lived JWT with the same payload structure as password login but with an expiry of 8 hours instead of 24 hours. Insert a session row. Return the token and user profile.

### POST /api/auth/logout

This route requires authentication (the JWT middleware must run on it).

Extract the JWT from the Authorization header. Hash it with SHA-256. Delete the matching row from the sessions table. Return a success response.

On the frontend, when logout is called, clear the JWT from localStorage, clear the Zustand auth store, and navigate to the login screen.

### GET /api/auth/me

This route requires authentication.

Return the current user's profile and permissions based on the JWT payload. Also fetch the latest permission set from the database (in case permissions were updated since the token was issued) and return that alongside the token-embedded permissions.

### POST /api/auth/change-password

This route requires authentication.

Accepts current_password, new_password, and confirm_new_password in the request body.

Validate that new_password and confirm_new_password match. Validate that new_password meets the minimum requirements (8 characters, uppercase, lowercase, number).

Fetch the user from the database. Use bcrypt to verify current_password against the stored hash. If wrong, return a 400 error: "Current password is incorrect."

Hash the new password with bcrypt cost factor 12. Update the password_hash in the users table.

Delete all session rows for this user from the sessions table (this invalidates all active sessions on all devices). Return a success response.

On the frontend, after a successful password change, clear the JWT, show a message "Password changed. Please log in again.", and redirect to the login screen.

---

## Auth Middleware

Create an Express middleware function that must be applied to every API route except /api/setup/status, /api/setup/complete, /api/auth/login, and /api/auth/pin-login.

The middleware must do the following on every protected request:

Extract the JWT from the Authorization header. The header format must be "Bearer [token]". If no Authorization header is present or the format is wrong, return a 401 response with the message "Authentication required."

Retrieve the JWT secret from Electron's safeStorage and verify the token signature. If the token is invalid or expired, return a 401 response with the message "Session expired. Please log in again."

Hash the token with SHA-256 and look it up in the sessions table. If no matching session is found, or if the session's expires_at is in the past, return a 401 response. This check ensures that logged-out tokens (which have had their session deleted) are rejected even if the JWT itself has not yet expired.

If all checks pass, attach the decoded JWT payload (user id, username, role id, permissions array) to the Express request object so that route handlers can access it without re-querying the database.

Apply this middleware globally to all routes under the /api path except the four public endpoints listed above.

---

## Permission Checking Utility

Create a reusable utility function on the server side that route handlers can call to check whether the authenticated user has a specific permission. The function should accept the request object and a permission flag string, and return true if the user's permissions array includes that flag, or throw a 403 error with the message "You do not have permission to perform this action." if they do not.

---

## Zustand Auth Store

Update the auth store that was created as an empty shell in Sprint 1. The auth store should hold and manage the following state:

The JWT token string (or null if not authenticated).

The user profile object containing id, name, username, and role name (or null if not authenticated).

The permissions array — an array of permission flag strings that the current user has been granted.

A boolean isAuthenticated derived from whether the token is non-null.

A boolean isLoading for the initial auth check on app load.

Actions in the store:

A login action that accepts the token, user profile, and permissions array, stores them in the Zustand state, and persists the token to localStorage.

A logout action that clears all auth state and removes the token from localStorage.

A hasPermission action that accepts a permission flag string and returns true if that flag is in the permissions array, false otherwise. This is the function React components will call to decide whether to show or hide UI elements.

An initializeAuth action that is called when the app first loads. It reads the token from localStorage, and if a token exists, calls GET /api/auth/me to validate it and refresh the user profile and permissions. If the token is expired or invalid, it calls logout automatically.

---

## Protected Route Component

Create a React component called ProtectedRoute that wraps the React Router routes. It should:

Check whether the user is authenticated via the Zustand auth store.

If not authenticated, redirect to the login screen.

Optionally accept a required permission flag as a prop. If a permission flag is provided, check whether the current user has that permission using hasPermission. If they do not, show a "Access Denied" page with the message "You do not have permission to access this page." styled in the dark theme colors.

Wrap all 8 sidebar page routes with this component so that unauthenticated users cannot access any page.

---

## Frontend Auth Flow on App Load

When the React app loads for the first time (or after a refresh), it should:

Show a full-screen loading spinner on the page background color.

Call the initializeAuth action from the Zustand auth store.

Simultaneously call /api/setup/status.

Once both calls complete, make the routing decision: if setup is not complete, go to wizard. If setup is complete but not authenticated, go to login. If setup is complete and authenticated (token was valid in localStorage), go to Dashboard.

This means a staff member who was previously logged in and reloads the app will be taken directly to the Dashboard without needing to log in again, as long as their token has not expired.

---

## Session Persistence and Token Storage

Store the JWT token in localStorage under the key "khaani_peeni_auth_token". This allows the session to persist across Electron app restarts and browser reloads on LAN devices.

When the app initializes, always validate the stored token against the server (via GET /api/auth/me) before trusting it. Do not blindly trust a token from localStorage without server-side validation — the session may have been deleted (e.g., due to a password change) even if the token has not yet expired.

---

## UI Wiring After Login

After a successful login, the persistent sidebar and top bar that were built in Sprint 1 must now show real data:

Update the Profile panel at the bottom of the sidebar to show the logged-in user's name and their role name as a badge. The role badge should use the accent color background for Admin and the blue color for other roles.

Update the user avatar in the top bar to show the first letter of the logged-in user's name inside the avatar circle.

The sidebar navigation items must respect permissions. If the logged-in user does not have the ACCESS permission for a module (for example, a Waiter does not have ACCESS_ANALYTICS), that sidebar item must be hidden entirely for that user. Use the hasPermission function from the Zustand store to control sidebar item visibility.

For Kitchen Staff, who only have ACCESS_ORDERS, the sidebar should show only the Orders item and hide all others.

---

## Error Handling Standards

All API error responses in this sprint (and going forward for all future sprints) must follow this exact JSON format:

The response body must be a JSON object with a success field set to false and an error object containing a code field (a short string like INVALID_CREDENTIALS, ACCOUNT_DEACTIVATED, SESSION_EXPIRED, FORBIDDEN, etc.) and a message field (a human-readable string suitable for displaying directly to the user with no technical jargon).

All successful API responses must return a JSON object with a success field set to true and a data field containing the response payload.

This format must be used consistently across every API endpoint in the application from this sprint forward.

---

## Security Rules

The JWT secret must never appear in any source code file, environment file, or configuration file. It must only ever exist in Electron's safeStorage and in memory during request handling.

Passwords must always be hashed with bcrypt at cost factor 12 before storing. Never store plain-text passwords.

PIN values are stored as plain text (they are short numeric convenience codes, not security credentials).

The sessions table acts as a server-side session registry. Deleting a session row immediately invalidates that token even before its JWT expiry time. This is the logout and password-change invalidation mechanism.

Never return password_hash, token_hash, or any other sensitive internal fields in any API response.

Always return generic error messages for authentication failures — never reveal whether the username exists or which field was wrong.

---

## What the App Should Look Like After This Sprint

When a user opens the app for the first time on a fresh database, they see the setup wizard. They complete the three steps, and on completion the app redirects them to the login screen with a success message.

On the login screen, they can enter the admin credentials created during setup and log in successfully. After login, they land on the Dashboard placeholder page with their name shown in the sidebar profile panel and the correct permissions applied to sidebar visibility.

If they refresh the app or close and reopen it, the stored token is validated and they are returned to the Dashboard without needing to log in again.

If they log out, the token is invalidated server-side and they are returned to the login screen. Refreshing after logout shows the login screen, not the Dashboard.

The PIN login tab shows all active staff members (initially just the Admin). Selecting the Admin and entering their PIN (if set) logs in via PIN. If no PIN is configured, the appropriate message is shown.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

Do not build any other module pages or features. This sprint is entirely focused on auth, setup wizard, and login.

The setup wizard must be completely inaccessible after setup is complete. Enforce this at both the frontend routing level and the API level (/api/setup/complete must return an error if setup is already complete).

Every API route added in this sprint (and all future sprints) must use the auth middleware except for the explicitly listed public routes.

Do not store the JWT secret anywhere other than Electron's safeStorage. This is a hard security requirement.

The permission-based sidebar visibility must work correctly for all four default roles. Test mentally: an Admin sees all 8 sidebar items, a Cashier sees Dashboard, Orders, and Receipts, a Waiter sees Dashboard and Orders, and Kitchen Staff sees only Orders.
