# Sprint 18 — Local Sync Server & Real-Time Architecture
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 18. Sprints 1 through 17 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, complete Orders module, complete billing flow, complete Receipts module, complete Stock module, complete Customers module, complete Discounts and Coupons management, and complete Analytics module are all working.

In this sprint your job is to build the complete Local Sync Server architecture and fully wire every real-time event across the entire application. The Local Sync Server is the edge coordination layer that makes khaani-peeni work reliably in restaurant environments where internet connectivity may be unreliable. It allows all devices on the same WiFi or LAN network — waiter tablets, cashier systems, kitchen displays, and dashboard terminals — to stay in sync with each other even when the internet is down.

This is the most architecturally complex sprint in the project. Read every section of this prompt carefully and completely before writing a single line of code. The failure modes, fallback paths, conflict detection, and reconciliation logic must all be implemented exactly as specified. Nothing in this sprint can be approximate — these are the reliability guarantees the restaurant depends on during live service.

---

## What Was Already Built vs What This Sprint Completes

In earlier sprints the following real-time infrastructure was already put in place:

Sprint 1 scaffolded the Socket.io server on the same Express process and initialized the Socket.io client in the React renderer.

Sprint 6 completed the Socket.io client initialization, set up the AUTHENTICATE event, built the server-side user-socket Map, and created the emitToUser, emitToRole, and emitToAll utility functions.

All subsequent sprints (7 through 17) used emitToAll, emitToUser, and emitToRole to emit events after database mutations. Every event defined in the TRD is being emitted correctly by the existing endpoints.

What this sprint adds is the Local Sync Server coordination layer on top of this existing Socket.io infrastructure. It adds the offline mode detection and automatic switching, the sync_events table processing pipeline, the mDNS advertisement for LAN auto-discovery, the cloud sync queue with reconnection logic, the isolated mode event log per device, the conflict detection and Admin resolution UI, and the complete LAN IP access architecture for browser-based devices.

---

## LAN IP Access Architecture

The Electron main process already starts the Express server bound to 0.0.0.0:3000 from Sprint 1. Any device on the same WiFi or LAN can navigate to http://[HOST-IP]:3000 and load the React app in a browser. This basic capability was part of the Sprint 1 foundation. In this sprint complete the following additional pieces of the LAN access architecture.

### Displaying the Local IP in the UI

The main Electron process has access to the machine's network interfaces via Node.js. In the main process, enumerate all network interfaces and find the first non-loopback IPv4 address. Expose this IP to the renderer process via the IPC preload bridge that was set up in Sprint 1.

In the Restaurant Settings page under System Configuration, add a new read-only display section labeled "LAN Access" showing: "Other devices on the same network can access khaani-peeni at:" followed by the IP address and port displayed prominently as a clickable link: http://[IP]:3000 in the accent color. Below it show a note: "Make sure all devices are connected to the same WiFi or LAN network." in muted text. Add a copy-to-clipboard button beside the IP address.

### mDNS Advertisement

Use the mdns or multicast-dns npm package to advertise the khaani-peeni server on the local network. The Electron main process should advertise the service as pos-local-server.local on port 3000 via mDNS when the app starts. This allows other devices on the same network to discover the server by hostname without knowing the IP address.

If the mDNS advertisement fails (which can happen on some network configurations), log the failure gracefully and fall back to IP-based access only. Do not crash the app if mDNS fails.

### Last-Known IP Cache on Client Devices

On browser-based LAN client devices (tablets and phones accessing via browser), the last successfully connected server IP should be cached in the browser's localStorage under the key khaani_peeni_server_ip. When the browser loads, it should attempt to connect to the cached IP first. If the connection succeeds, proceed normally. If it fails, show a connection screen prompting the user to enter the server IP manually or to wait for mDNS resolution.

In the Electron app itself (the main machine running the server), this cache is not needed since it always connects to localhost:3000.

---

## Sync Events Pipeline

Every meaningful user action in the system already creates an audit_log entry. In addition, every action that needs to propagate to other devices or sync to the cloud should also create a sync_events entry. This sprint wires the sync_events table into the action pipeline.

### What Triggers a Sync Event

The following actions must create a sync_events row in addition to their normal database operations. Wire these into the existing API endpoints:

ORDER_CREATED — created by POST /api/orders
ITEM_ADDED — created by POST /api/orders/:id/items
KOT_SENT — created by POST /api/orders/:id/kot
ORDER_STATUS_CHANGED — created by PUT /api/orders/:id/status
ORDER_COMPLETED — created by PUT /api/orders/:id/status when new status is COMPLETED
RECEIPT_GENERATED — created by POST /api/orders/:id/bill
STOCK_DEDUCTED — created by the stock deduction trigger after billing
WASTAGE_LOGGED — created by POST /api/stock/wastage
LOW_STOCK_ALERT — created when threshold is breached
MENU_CHANGED — created by any menu mutation endpoint
RECEIPT_VOIDED — created by POST /api/receipts/:id/void
CONFLICT_DETECTED — created by the LSS reconciliation logic described later

For each sync_events row, populate: a UUID event_id generated at insertion time, the event_type string, the payload as the full JSON of the relevant data, the device_id of the originating device (discussed below), the user_id from the JWT, processed = 0, and created_at.

### Device Identity

Every request to the API must be identifiable by device. Add a device-id header convention: the client (both the Electron renderer and browser LAN clients) must include an X-Device-ID header on every API request. This header contains a UUID that is generated once per device and stored in localStorage (for browser clients) or in Electron's userData (for the Electron app) under the key khaani_peeni_device_id.

If no X-Device-ID header is present on a request, the server generates a temporary one for that request. However the client is strongly expected to send it.

Update the API client layer in the frontend to automatically include this header on every request. If no device ID is stored locally, generate one (UUID v4) and store it before making the first request.

### Cloud Sync Queue

The sync_events table acts as a persistent event queue for cloud sync. In this v1 application there is no actual cloud backend, but the infrastructure is prepared. The processed flag on each sync_events row indicates whether the event has been acknowledged by the cloud. All rows start with processed = 0.

Implement a background job that runs every 60 seconds on the server and checks for sync_events rows where processed = 0 and created_at is older than 5 seconds (to avoid processing events that are still being written). For each unprocessed event, attempt to POST it to a cloud endpoint if one is configured in the outlet_config. In this v1, there is no cloud endpoint, so this background job should simply log the count of unprocessed events and mark them as processed with cloud_acked_at set to the current timestamp after a short delay simulating acknowledgment. This simulated processing keeps the queue from growing indefinitely and prepares the full cloud sync architecture for when a cloud backend is added.

Add a read-only display in Restaurant Settings → System Configuration showing "Pending Sync Events: [count]" where count is the number of sync_events rows with processed = 0. If the count is 0, show "All events synced." in the green color. If the count is greater than 0, show the count in the yellow color.

---

## Online Mode vs Offline Mode

### Connectivity Detection

The server must detect whether internet connectivity is available. Implement a lightweight connectivity check: every 30 seconds, attempt an HTTP GET request to a reliable external endpoint such as https://dns.google or https://one.one.one.one with a 3-second timeout. If the request succeeds, the system is in Online Mode. If it fails, the system transitions to Offline Mode.

Store the current connectivity mode in a server-side variable. Expose it via a GET /api/system/connectivity endpoint that returns the current mode (ONLINE or OFFLINE) and the last connectivity check timestamp. The frontend should poll this endpoint every 30 seconds and update the UI accordingly.

### Online Mode Indicator in UI

In the top bar of the application, add a small connectivity indicator to the left of the notification bell. In Online Mode, show a small green dot with the tooltip "Online — connected to internet." In Offline Mode, show a small yellow dot with the tooltip "Offline — running on local network only. All operations continue normally." Do not show a red error state — offline operation is fully supported and normal.

When the mode transitions from Online to Offline, show a brief informational toast: "Internet connection lost. khaani-peeni is running on local network only. All operations continue normally." Use the yellow color. Auto-dismiss after 5 seconds.

When the mode transitions from Offline back to Online, show a brief success toast: "Internet connection restored." Auto-dismiss after 3 seconds.

### Offline Mode Behavior

In Offline Mode, all operations must continue exactly as normal. No features are disabled. No error screens are shown. The SQLite database, the Express API, and the Socket.io real-time sync all continue to function within the local network. The only difference is that the cloud sync queue accumulates unprocessed events which will be sent when connectivity is restored.

The permission system must continue to function in Offline Mode. The server-side auth middleware reads permissions from the SQLite database directly, which is always available locally. The JWT verification uses the secret from Electron's safeStorage which is always accessible locally. There is no external permission lookup.

---

## Local Sync Server Modes

The Local Sync Server (LSS) runs as the same Express and Socket.io server process that has been running since Sprint 1. It does not need to be a separate process. It is simply the same embedded server that all devices connect to. The naming distinguishes its role as the edge coordination layer.

### LSS as Relay in Online Mode

In Online Mode, the LSS forwards events to the cloud sync queue (via the sync_events table) and broadcasts them to all local clients via Socket.io. The cloud is the primary authority for configuration changes. Local state is the primary authority for operational data (orders, receipts, stock).

### LSS as Primary Authority in Offline Mode

In Offline Mode, the LSS becomes the sole authority for all data. All devices on the LAN continue to communicate through it. No operation requires internet. The sync_events queue accumulates and is processed when Online Mode is restored.

### Isolated Mode — LSS Down

Isolated Mode occurs when the LSS itself becomes unavailable. This happens if the Electron app running the server crashes or if the main machine loses power. In this mode, each connected device operates independently.

Each device maintains a local event buffer in memory (not in localStorage — just in memory for the session) that records events generated while isolated. These events are tagged with the device_id and a local sequence number. When the LSS comes back online, each device submits its isolated-mode event log to the server for reconciliation. Implement the /api/sync/reconcile endpoint for this purpose.

For the browser-based clients accessing via LAN, implement a check: when the Socket.io connection drops and cannot reconnect for more than 10 seconds, show a persistent banner at the top of the page: "Lost connection to the khaani-peeni server. Working in isolated mode. Your actions are being saved locally." Use the yellow color background for the banner. When the connection is restored, the banner auto-dismisses and the reconciliation process begins automatically.

---

## KOT Delivery Two-Path Model

KOT delivery must never fail silently. This was already partly implemented in Sprint 10 with the retry logic. This sprint completes the two-path delivery model.

### Primary Path — Through LSS

The primary KOT delivery path is the Socket.io KOT_SENT event emitted by the server to all connected clients. The kitchen display receives this event and renders the KOT card. This path was fully implemented in Sprint 10.

### Fallback Path — Direct Peer-to-Peer

If the primary path fails (meaning no kitchen display client is connected to the LSS when the KOT_SENT event is emitted), implement a fallback: the server stores the KOT in the QUEUED state (already done in Sprint 10) and the retry mechanism attempts re-delivery every 30 seconds (already done in Sprint 10).

The new addition in this sprint is the peer-to-peer fallback attempt. When a KOT enters the QUEUED state, the server should emit a KOT_DELIVERY_FAILED event back to the originating device (the waiter's device). This event includes the KOT payload and a suggested fallback: "Kitchen display unreachable. KOT is queued for retry. If urgent, contact kitchen staff directly."

On the frontend, when a KOT_DELIVERY_FAILED event is received, update the notification bell with a KOT_FAILURE notification as defined in Sprint 6. Show a persistent warning toast on the waiter's screen: "KOT could not be delivered to kitchen. It will retry automatically every 30 seconds. You will be notified when delivered." Use the yellow color.

When the kitchen display comes back online (Socket.io reconnects), it automatically requests the pending KOT batches for the current day from the server using GET /api/orders?include_kot_batches=true&kot_status=QUEUED. The server returns all QUEUED and FAILED KOT batches. The kitchen display renders these as KOT cards immediately. The server updates their delivery_status to DELIVERED.

---

## Cloud Sync on Reconnection

When internet connectivity is restored after an Offline Mode period, the LSS initiates a structured sync process. In this v1, since there is no actual cloud backend, implement the sync as a simulated process that processes the accumulated sync_events queue. The architecture is prepared for a real cloud backend to be plugged in later.

### Sync Priority Order

When processing the accumulated sync_events queue on reconnection, process events in this priority order:

First priority — financial records: all RECEIPT_GENERATED and RECEIPT_VOIDED events.
Second priority — order lifecycle events: ORDER_CREATED, ITEM_ADDED, KOT_SENT, ORDER_STATUS_CHANGED, ORDER_COMPLETED in chronological order.
Third priority — stock changes: STOCK_DEDUCTED, WASTAGE_LOGGED.
Fourth priority — configuration changes: MENU_CHANGED events last.

Mark each event as processed in the sync_events table as it is handled. Update cloud_acked_at to the current timestamp.

### Conflict Detection on Reconnection

When the LSS processes accumulated events after an Offline Mode period or after Isolated Mode reconciliation, it must detect conflicts. A conflict occurs when two events from different devices affect the same entity in incompatible ways.

The most common conflict scenario: two devices billing the same order simultaneously while isolated. Detect this by checking whether any order_id appears in more than one RECEIPT_GENERATED event from different device_ids. If such a duplicate is found, create a CONFLICT_DETECTED sync_events entry and emit a CONFLICT_DETECTED Socket.io event to all Admin-role connected sockets.

---

## Isolated Mode Reconciliation

When the LSS comes back online after being unavailable, implement the following reconciliation flow.

Each device that was operating in isolated mode submits its event log to POST /api/sync/reconcile. The request body contains an array of events generated during the isolated period, each with its event_type, payload, device_id, local_sequence_number, and created_at timestamp.

The server processes these submitted events in chronological order across all devices. It deduplicates using the event_id UUID (already present on sync_events rows from normal operation — for isolated-mode events, generate a UUID on submission if not already set). It detects conflicts as described above.

For non-conflicting events, apply them to the database if they have not already been applied (check by event_id). For conflicting events, store them with a CONFLICT_DETECTED marker and notify Admin.

Return a reconciliation summary to each submitting device: how many events were applied, how many were duplicates, and how many conflicts were detected.

---

## Conflict Resolution UI

When a CONFLICT_DETECTED event is received on Admin devices, show a persistent notification in the notification bell using the SYNC_CONFLICT notification type defined in Sprint 6.

In addition, add a Conflict Resolution section to Restaurant Settings → System Configuration. This section appears only when unresolved conflicts exist. Show a badge count on the System Configuration menu item when conflicts are pending.

The Conflict Resolution section shows a list of detected conflicts. Each conflict entry shows:

The entity type and ID, for example "Order #42" or "Receipt #2026-04-13-00015."

The conflicting devices: "Device A ([device_id_short]) and Device B ([device_id_short])."

The conflict timestamp.

A "Resolve" button that opens the Conflict Resolution Modal.

### Conflict Resolution Modal

The Conflict Resolution Modal shows a side-by-side comparison of the two conflicting versions. The left side shows Version A with all relevant fields (total amounts, items, payment status, timestamps). The right side shows Version B. Both sides use the card background color. A vertical divider separates them.

Conflicting field values are highlighted in yellow to draw attention to the differences.

The modal has three buttons at the bottom: "Use Version A", "Use Version B", and "Keep Both as Separate Records" (only available for certain entity types where duplicates can be separated).

When the Admin makes a selection, call POST /api/sync/resolve-conflict with the conflict_id and the selected_version. The server applies the selected version, marks the conflict as resolved, and creates an audit log entry with: action CONFLICT_RESOLVED, entity details, resolution choice, resolved_by user id, and resolved_at timestamp.

Show a success toast: "Conflict resolved. Selected version has been applied." Dismiss the modal and remove the conflict from the pending list.

---

## Device Discovery Summary Display

In Restaurant Settings → System Configuration, in the LAN Access section, add a "Connected Devices" subsection below the IP display. Show a real-time list of all currently connected Socket.io clients. For each connected device show: the device_id (shortened to first 8 characters), the user name logged in on that device, and the connection duration (how long ago they connected). This list updates in real time as devices connect and disconnect. Use the Socket.io connection events already tracked in the user-socket Map from Sprint 6.

Show a summary line above the list: "[N] device(s) currently connected." Update this count in real time.

---

## Settings: DHCP Reservation Note

In Restaurant Settings → System Configuration, in the LAN Access section, add a static informational card below the Connected Devices list. The card uses the card background color with a blue left border. It shows the heading "Production Deployment Recommendation" in the blue color and the following text in muted color: "For reliable LAN access in a live restaurant environment, configure your router with a DHCP reservation for this machine's MAC address. This ensures the server's IP address never changes, preventing devices from losing connection when the router reassigns IPs. Contact your network administrator or router manufacturer for instructions."

This is a static informational display only — no interactive elements needed.

---

## API Endpoints for This Sprint

GET /api/system/connectivity — no special permission required beyond authentication. Returns the current connectivity mode (ONLINE or OFFLINE), the last_check_at timestamp, and the count of unprocessed sync_events. Used by the frontend connectivity indicator.

GET /api/sync/status — requires ACCESS_SETTINGS permission. Returns a summary of the sync pipeline: total sync_events count, unprocessed count, oldest unprocessed event timestamp, conflict count pending resolution, and the list of currently connected devices (from the user-socket Map). Used by the System Configuration LAN Access section.

POST /api/sync/reconcile — requires authentication. Accepts an array of isolated-mode events. Processes them in chronological order. Detects and logs conflicts. Returns a reconciliation summary object with applied_count, duplicate_count, and conflict_count.

POST /api/sync/resolve-conflict — requires CAN_CONFIGURE_SETTINGS permission. Accepts conflict_id and selected_version (A or B). Applies the selected version. Marks the conflict as resolved. Creates audit log entry. Returns the resolved conflict record.

GET /api/sync/conflicts — requires CAN_CONFIGURE_SETTINGS permission. Returns all unresolved conflicts from sync_events where event_type = CONFLICT_DETECTED. For each conflict, return the full payload including both versions for comparison.

---

## Complete Socket.io Event Audit

This sprint is the final sprint that deals with real-time infrastructure. Use this opportunity to audit every Socket.io event emitted across the entire application and ensure they are all correctly implemented. Walk through each event in the system and verify:

ORDER_CREATED is emitted by POST /api/orders and received by the Orders module frontend to update the table grid.

ITEM_ADDED is emitted by POST /api/orders/:id/items and received by kitchen display and cashier devices.

KOT_SENT is emitted by POST /api/orders/:id/kot and received by the Kitchen view to show new KOT cards.

ORDER_STATUS_CHANGED is emitted by PUT /api/orders/:id/status and received by all devices to update order card status badges.

ORDER_COMPLETED is emitted as a special case of ORDER_STATUS_CHANGED when status transitions to COMPLETED and received by cashier devices.

RECEIPT_GENERATED is emitted by POST /api/orders/:id/bill and received by all devices to update table cards to available.

STOCK_DEDUCTED is emitted after billing stock deduction and received by the Stock module to update ingredient rows.

LOW_STOCK_ALERT is emitted when a threshold is breached and received by the notification bell.

WASTAGE_LOGGED is emitted by POST /api/stock/wastage and received by the notification bell and Stock module.

MENU_CHANGED is emitted by all menu mutation endpoints and received by all devices to invalidate the POS data cache.

RECEIPT_VOIDED is emitted by POST /api/receipts/:id/void and received by all devices.

CONFLICT_DETECTED is emitted by the reconciliation process and received by Admin devices for the notification bell.

ROLE_PERMISSIONS_UPDATED is emitted by PUT /api/roles/:id and received by all connected users with that role to update their permissions in real time.

For any event that is missing its frontend listener or its server-side emission, add it now. This audit ensures the real-time architecture is complete and consistent across all modules.

---

## What the App Should Look Like After This Sprint

In Restaurant Settings → System Configuration, the LAN Access section shows the local IP address with a copy button and the note about same-network access. A list of currently connected devices shows in real time. The Connected Devices count updates when a new device connects via browser. The DHCP reservation recommendation card is visible below the device list. The Pending Sync Events counter shows 0 or the current unprocessed count.

In the top bar, the connectivity indicator shows a green dot when internet is available and a yellow dot when offline. Disconnecting the machine from the internet causes the indicator to turn yellow and a brief toast appears. Reconnecting causes a success toast.

On a browser-based LAN device (a tablet or phone on the same WiFi), navigating to http://[HOST-IP]:3000 loads the full khaani-peeni application. The device appears in the Connected Devices list in Settings. Actions taken on the browser device (creating an order, sending a KOT) are reflected in real time on the Electron app and other connected devices.

If the Electron app is temporarily closed (simulating Isolated Mode), browser clients show the "Lost connection to server" banner. When the Electron app is reopened, the banner dismisses and any isolated-mode events are submitted for reconciliation.

When a conflict is detected after reconciliation, the SYNC_CONFLICT notification appears in the notification bell. Navigating to Restaurant Settings shows the Conflict Resolution section with the pending conflict. Clicking Resolve opens the side-by-side modal. Selecting a version applies the resolution and removes the conflict from the list.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

The mDNS advertisement is best-effort. If the mdns package fails to install or fails to run on the target Windows machine, the application must continue working with IP-based access. Wrap all mDNS code in try-catch and log failures gracefully. Do not let mDNS failure crash the app or break any other functionality.

The connectivity check must use a short timeout (3 seconds maximum). A slow or unresponsive internet connection should be treated as offline rather than causing the check to hang. Use Promise.race with a timeout promise to implement this.

All sync_events insertions must be non-blocking with respect to the primary API operation. The primary operation (creating an order, generating a receipt, etc.) must not wait for the sync_events insert to complete. Use asynchronous inserts that do not block the API response. If a sync_events insert fails, log the failure but do not fail the primary operation.

The Conflict Resolution UI is for Admin only. No other role should see the Conflict Resolution section or receive CONFLICT_DETECTED notifications. Use the CAN_CONFIGURE_SETTINGS permission gate.

The Socket.io event audit at the end of this sprint must result in every event having both a confirmed server-side emitter and a confirmed frontend listener. Document any events that were missing and the fixes applied. Leave a comment in the relevant files noting that the event wiring was completed in Sprint 18.

Do not build the remaining Additional Charges and Custom Fields management, the Dashboard full wiring, or the packaging configuration in this sprint. Those are built in Sprints 19 and 20 respectively.
