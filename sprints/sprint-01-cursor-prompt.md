# Sprint 1 — Project Scaffolding & Core Infrastructure
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is a full-featured Point of Sale system for restaurants, built as an Electron desktop app that also serves its UI over LAN so any device on the same WiFi network can access it through a browser without installing anything.

This is Sprint 1. Your job in this sprint is to set up the complete project foundation — the Electron shell, the embedded server, the database connection, the UI framework with the correct dark theme, the folder structure, the base routing, and the application shell layout. No business logic is built in this sprint. Everything you create here will be the foundation that every future sprint builds on top of. Do this carefully and correctly because everything depends on it.

---

## Tech Stack — Non-Negotiable

Use exactly the following technologies. Do not substitute any of them:

- **Electron 28** as the desktop application shell
- **React 18** as the frontend UI framework
- **TypeScript 5** as the language for all files across the entire project
- **Vite** as the build tool and dev server for the React renderer
- **Tailwind CSS 3** for styling
- **shadcn/ui** (latest) for UI components
- **Zustand 4** for client-side state management
- **Express 4** as the embedded HTTP server running inside the Electron main process
- **Socket.io 4** for real-time WebSocket communication (server and client both)
- **better-sqlite3** (latest) as the SQLite database driver
- **Drizzle ORM** (latest) for database schema definition and query building
- **electron-builder 24** for packaging the app into a Windows .exe installer

---

## Project Folder Structure

Create the project in the current directory. The folder structure must be organized as follows. Set this up from the start and do not deviate from it in future sprints:

Create a root-level project with a clear separation between three major parts: the Electron main process code, the React renderer (frontend) code, and the Express server code. Also create a shared folder for TypeScript types and constants that are used across all three parts.

The main process folder should contain the Electron entry point, the IPC handlers, and the server startup logic.

The server folder should contain the Express app setup, all API route files organized by module (auth, menu, orders, receipts, stock, analytics, settings, customers, tables, notices, discounts, dashboard), the Socket.io event handlers, and the database connection and Drizzle ORM configuration.

The renderer folder should contain the React application entry point, the main App component, the React Router configuration, all page components (one per sidebar section), all shared UI components, the Zustand store files, and the Tailwind CSS entry file.

The shared folder should contain TypeScript type definitions and constants that are imported by both the server and renderer sides.

---

## Electron Main Process Setup

The Electron main process must do the following:

Start by initializing the Express server before the Electron BrowserWindow is created. The Express server must bind to all network interfaces (0.0.0.0) on port 3000. This is what allows other devices on the same LAN to access the app by navigating to the host machine's IP address at port 3000 in their browser.

Create the main BrowserWindow with a minimum window size suitable for a POS application (at least 1280 by 800 pixels). In development mode, the window should load the Vite dev server URL. In production mode, the window should load the React bundle served by the embedded Express server at localhost:3000.

Configure the BrowserWindow with the appropriate security settings for an Electron app that also runs a local server. Enable nodeIntegration carefully — use contextIsolation with a preload script for any IPC communication between the renderer and the main process.

The main process should handle the standard Electron app lifecycle events: ready, window-all-closed, and activate.

Set up a preload script that exposes a safe IPC bridge between the renderer and the main process. For now this bridge only needs to expose the ability to get the local machine's IP address (so the UI can display "Connect other devices at http://[IP]:3000").

---

## Embedded Express Server Setup

Inside the server folder, create a well-structured Express application. This Express app serves two purposes simultaneously: it is the REST API server for all business logic, and it serves the compiled React frontend bundle as a static site so LAN devices can load the app in their browser.

Set up the Express app with JSON body parsing middleware and CORS middleware configured to allow requests from any origin on the local network.

Create a base router that will have all API routes mounted under the path /api. For this sprint, create placeholder router files for every module that will be built in future sprints: auth, settings, tables, menu, orders, receipts, stock, analytics, staff, customers, notices, discounts, and dashboard. Each placeholder router should just have a single GET route that returns a JSON response saying the module is coming soon. Mount all these routers on the main Express app.

Set up Socket.io on the same HTTP server instance as Express. For this sprint, just initialize the Socket.io server and log a message when a client connects or disconnects. The actual event handling will be added in future sprints.

In production, the Express server should serve the compiled React bundle from the dist folder as static files, with a fallback to index.html for client-side routing.

---

## Database Setup

Create the database connection file using better-sqlite3. The SQLite database file should be stored in the Electron app's userData directory (obtained via Electron's app.getPath('userData')). This ensures the database is stored in the correct OS-protected location on Windows.

Initialize Drizzle ORM with the better-sqlite3 connection.

Apply two critical SQLite performance pragmas immediately after the database connection is established: enable WAL journal mode (PRAGMA journal_mode=WAL) and set synchronous to NORMAL (PRAGMA synchronous=NORMAL). These are required for performance as specified in the technical requirements.

Create a database initialization function that runs on app startup. For this sprint, this function just needs to establish the connection and apply the pragmas. In Sprint 2, the actual schema migrations will be added to this function.

Export the database instance and the Drizzle ORM instance so they can be imported by all route files.

---

## Tailwind CSS Configuration

Configure Tailwind CSS with the following custom dark theme color tokens. These are the exact colors that must be used throughout the entire application. Define them as CSS custom properties (CSS variables) in the global stylesheet and also register them in the Tailwind config so they can be used as Tailwind utility classes:

- Background page color (--bg-page): #302E30 — this is the main window and page background
- Background card color (--bg-card): #3C393C — used for cards, table header rows, and the sidebar
- Background modal color (--bg-modal): #535053 — used for modals, popovers, sub-rows, and overlays
- Foreground white (--fg-white): #FFFFFF — primary text color
- Foreground muted (--fg-muted): #BBBBBB — secondary and descriptive text
- Accent color (--accent): #E87C6C — primary brand accent used for buttons, active highlights, and H1 headings
- Foreground blue (--fg-blue): #7EC8E3 — API labels and info callouts
- Foreground green (--fg-green): #7ED99F — success states and active badges
- Foreground yellow (--fg-yellow): #F0D080 — warning states and section headings
- Foreground red (--fg-red): #F07070 — error states, destructive actions, and void badges

Set the Tailwind base layer to use #302E30 as the default background color and #FFFFFF as the default text color for the entire application body. The app is dark-theme only — there is no light mode.

---

## shadcn/ui Configuration

Install and configure shadcn/ui. Override its default theme variables to use the dark color tokens defined above. The shadcn/ui components must visually match the dark theme — no default light-mode shadcn styling should appear anywhere.

Install the following shadcn/ui components to start with since they will be needed for the shell layout in this sprint: Button, Badge, Avatar, Separator, Tooltip, Sheet, and DropdownMenu.

---

## React Application & Routing

Set up React 18 with React Router for client-side routing. Create routes for all 8 sidebar pages. For this sprint each page is just a placeholder that renders the page name in the center of the screen using the correct theme colors. The actual page content is built in future sprints.

The 8 routes to create are:
- Dashboard (default route, path /)
- Orders (path /orders)
- Receipts (path /receipts)
- Stock (path /stock)
- Analytics (path /analytics)
- Menu (path /menu)
- Customers (path /customers)
- Restaurant Settings (path /settings)

---

## Application Shell Layout

Build the persistent application shell that wraps all pages. This shell must be present on every route and never unmount. It consists of three parts: the sidebar, the top bar, and the main content area.

### Sidebar

The sidebar should be a fixed-width vertical panel on the left side of the screen. Use the --bg-card color (#3C393C) as the sidebar background.

At the very top of the sidebar, display the app logo area with the text "khaani-peeni" styled prominently using the accent color (#E87C6C). Use a suitable food or restaurant icon from lucide-react next to the name as a placeholder logo.

Below the logo, render the navigation items for all 8 pages. Each navigation item should have an icon from lucide-react and a text label. Use the following icons as placeholders (these can be refined later):
- Dashboard: LayoutDashboard icon
- Orders: ShoppingCart icon
- Receipts: FileText icon
- Stock: Package icon
- Analytics: BarChart2 icon
- Menu: UtensilsCrossed icon
- Customers: Users icon
- Restaurant Settings: Settings icon

The active route should be highlighted using the accent color (#E87C6C) as a left border indicator and a slightly lighter background. Inactive items should use the muted foreground color (#BBBBBB) for the icon and label. On hover, items should brighten slightly.

At the very bottom of the sidebar, create the persistent Profile panel section. This should always be visible and should show a placeholder restaurant name, a placeholder user name, and a placeholder role badge. This will be wired to real data in a future sprint. Add a small circular avatar placeholder and a logout icon button. The Profile panel should be separated from the navigation items above it with a subtle divider using a slightly lighter color than the sidebar background.

### Top Bar

The top bar should be a horizontal bar at the top of the main content area (not spanning the sidebar). Use the --bg-card color (#3C393C) as the top bar background with a subtle bottom border.

On the left side of the top bar, display the current page name dynamically based on the active route. Style it as a heading using the --fg-yellow color (#F0D080).

On the right side of the top bar, place two elements side by side:
- A notification bell icon button (use the Bell icon from lucide-react). Add a placeholder badge showing the number zero on the bell to indicate unread notifications. The badge should use the accent color (#E87C6C). Clicking the bell should open a dropdown panel below it. For this sprint the dropdown can just say "No notifications yet" styled with the muted text color. The full notification system is wired in Sprint 6.
- A circular user avatar button next to the bell. Use the UserCircle icon from lucide-react as a placeholder. This will be wired to real user data in Sprint 6.

### Main Content Area

The main content area occupies the remaining space to the right of the sidebar and below the top bar. Use --bg-page (#302E30) as the background. Apply consistent padding inside. Each page's content renders here.

---

## Zustand Store Setup

Create the initial Zustand store files. For this sprint, create three store files as empty shells with their initial state shapes defined:

An auth store that will hold the current user's JWT token, user profile object, and permissions array. For now initialize it with null values. This store will be fully populated in Sprint 3.

A UI store that will hold global UI state such as notification count, sidebar collapse state, and any active modals. Initialize with sensible defaults.

A notifications store that will hold the array of in-app notifications for the notification bell. Initialize with an empty array.

---

## Development Experience

Configure the project so that running a single command starts everything needed for development: the Vite dev server for the React renderer, the Electron main process watching for changes, and the embedded Express server. Hot module replacement should work for the React components so UI changes reflect instantly without restarting Electron.

Configure TypeScript path aliases so that imports within the project use clean paths. Set up at minimum: an alias for the renderer source, an alias for the server source, and an alias for the shared types folder.

---

## electron-builder Configuration

Set up electron-builder for Windows builds. The output should be a Windows .exe NSIS installer. Configure the app metadata: name as "khaani-peeni", a placeholder description, and placeholder author information. The build output folder should be separate from the source. Configure electron-builder to include the correct files in the production build (the compiled renderer bundle, the compiled main process, the compiled server code, and the node_modules).

---

## What the App Should Look Like After This Sprint

When you run the app in development mode, you should see:
- An Electron window with the full dark-themed application shell
- The khaani-peeni name in the accent color at the top of the sidebar
- All 8 sidebar navigation items with icons, using the correct dark colors
- The active route highlighted with the accent color indicator
- The persistent Profile panel at the bottom of the sidebar
- The top bar with the current page name, notification bell with dropdown, and user avatar
- The main content area showing a placeholder for whichever route is active
- Clicking each sidebar item navigates to the corresponding placeholder page
- The notification bell opens a dropdown when clicked

When you open a browser on the same machine and navigate to http://localhost:3000, you should see the same React application loading in the browser (served by the embedded Express server). This confirms LAN access will work for other devices.

There should be no TypeScript errors and no console errors on startup.

---

## Important Rules for This Sprint

Do not build any business logic, database tables, authentication, or real data in this sprint. Everything is scaffolding and shell only.

Do not use any light-mode colors anywhere. The entire app is dark-theme only using the hex values specified above.

Do not use inline styles anywhere in the React components. Use only Tailwind utility classes and the CSS custom properties defined in the global stylesheet.

Every file must be TypeScript. No .js or .jsx files anywhere in the project.

Keep all components clean and modular. The sidebar, top bar, and main layout should be separate components, not one giant file.

Make sure the folder structure is exactly as described. Future sprints will add files into specific locations within this structure, and if the structure is wrong it will cause problems.

After completing the setup, confirm that the dev mode runs without errors and that the browser at localhost:3000 loads the app correctly.
