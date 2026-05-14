export interface PermissionRow {
  id: string;
  label: string;
  description: string;
}

export interface PermissionGroup {
  heading: string;
  permissions: PermissionRow[];
}

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    heading: "Module Access",
    permissions: [
      { id: "ACCESS_DASHBOARD", label: "ACCESS_DASHBOARD", description: "Access the Dashboard module" },
      { id: "ACCESS_ORDERS", label: "ACCESS_ORDERS", description: "Access the Orders module" },
      { id: "ACCESS_MENU", label: "ACCESS_MENU", description: "Access the Menu module" },
      { id: "ACCESS_STOCK", label: "ACCESS_STOCK", description: "Access the Stock module" },
      { id: "ACCESS_RECEIPTS", label: "ACCESS_RECEIPTS", description: "Access the Receipts module" },
      { id: "ACCESS_ANALYTICS", label: "ACCESS_ANALYTICS", description: "Access the Analytics module" },
      { id: "ACCESS_SETTINGS", label: "ACCESS_SETTINGS", description: "Access Restaurant Settings" },
    ],
  },
  {
    heading: "Operational Permissions",
    permissions: [
      { id: "CAN_CREATE_ORDER", label: "CAN_CREATE_ORDER", description: "Create new orders" },
      {
        id: "CAN_EDIT_ORDER",
        label: "CAN_EDIT_ORDER",
        description: "Modify existing orders (add/remove items, change quantity)",
      },
      { id: "CAN_CANCEL_ORDER", label: "CAN_CANCEL_ORDER", description: "Cancel items or entire orders" },
      {
        id: "CAN_MARK_ORDER_COMPLETED",
        label: "CAN_MARK_ORDER_COMPLETED",
        description: "Mark an order as Completed",
      },
      { id: "CAN_SEND_KOT", label: "CAN_SEND_KOT", description: "Send KOT to kitchen" },
    ],
  },
  {
    heading: "Financial Control",
    permissions: [
      {
        id: "CAN_REOPEN_BILLED_ORDER",
        label: "CAN_REOPEN_BILLED_ORDER",
        description: "Deprecated — use refunds/void instead (kept for legacy role rows)",
      },
      {
        id: "CAN_REFUND_RECEIPT",
        label: "CAN_REFUND_RECEIPT",
        description: "Record a linked partial or full refund on a finalized receipt",
      },
      { id: "CAN_VOID_RECEIPT", label: "CAN_VOID_RECEIPT", description: "Mark a receipt as VOID (irreversible)" },
      { id: "CAN_PRINT_INVOICE", label: "CAN_PRINT_INVOICE", description: "Print or reprint invoices" },
    ],
  },
  {
    heading: "Stock Control",
    permissions: [
      { id: "CAN_LOG_WASTAGE", label: "CAN_LOG_WASTAGE", description: "Log ingredient wastage" },
      { id: "CAN_ADD_STOCK", label: "CAN_ADD_STOCK", description: "Add inward stock entries" },
    ],
  },
  {
    heading: "Admin Control",
    permissions: [
      {
        id: "CAN_MANAGE_STAFF",
        label: "CAN_MANAGE_STAFF",
        description: "Add, edit, and deactivate staff members",
      },
      {
        id: "CAN_MANAGE_ROLES",
        label: "CAN_MANAGE_ROLES",
        description: "Create, edit, and delete roles and assign permissions",
      },
      {
        id: "CAN_CONFIGURE_SETTINGS",
        label: "CAN_CONFIGURE_SETTINGS",
        description: "Access and modify all system configuration",
      },
      {
        id: "CAN_MANAGE_STAFF_ATTENDANCE",
        label: "CAN_MANAGE_STAFF_ATTENDANCE",
        description: "Mark and update staff attendance records",
      },
      {
        id: "CAN_MANAGE_LEAVE_REQUESTS",
        label: "CAN_MANAGE_LEAVE_REQUESTS",
        description: "Approve and reject staff leave requests",
      },
      {
        id: "CAN_CREATE_WARNING",
        label: "CAN_CREATE_WARNING",
        description: "Issue disciplinary warnings to staff",
      },
      {
        id: "CAN_MANAGE_TABLES",
        label: "CAN_MANAGE_TABLES",
        description: "Create, edit, and delete floors, sections, and tables",
      },
      {
        id: "CAN_MANAGE_NOTICES",
        label: "CAN_MANAGE_NOTICES",
        description: "Create, edit, and delete restaurant notices",
      },
      {
        id: "CAN_VIEW_AUDIT_LOGS",
        label: "CAN_VIEW_AUDIT_LOGS",
        description: "View the Audit and Activity Logs sub-section (read-only)",
      },
      {
        id: "CAN_MANAGE_KITCHENS",
        label: "CAN_MANAGE_KITCHENS",
        description: "Manage kitchen stations, routing mode, and kitchen staff assignments",
      },
    ],
  },
];

export const ALL_PERMISSION_IDS: string[] = PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => p.id));
