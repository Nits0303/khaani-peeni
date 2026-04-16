# Sprint 17 — Analytics Module
## Cursor-Ready Prompt

---

You are building a Restaurant POS desktop application called **khaani-peeni**. This is Sprint 17. Sprints 1 through 16 are complete — the Electron shell, full database schema, auth system, login screens, complete Restaurant Settings page, Profile section, notification bell, complete Menu module, complete Orders module, complete billing flow, complete Receipts module, complete Stock module, complete Customers module, and complete Discounts and Coupons management are all working.

In this sprint your job is to build the complete Analytics module. The Analytics module is the intelligence layer of the application. It surfaces structured, actionable insights from orders, receipts, stock, and user actions using deterministic aggregation logic. No AI or machine learning is used — every number is derived from real data through deterministic SQL aggregations. The module is accessible only to Admin by default.

After this sprint, the Admin can view comprehensive sales analytics, operational performance metrics, financial risk indicators, and inventory consumption insights — all filterable by date range, order type, and payment status, with a one-hour cache keeping queries fast.

Read this entire prompt carefully before writing anything. The Analytics module involves complex aggregation queries, caching logic, and multiple chart types. Every metric definition must be implemented exactly as specified because the Admin will use these numbers for real business decisions.

---

## Analytics Module Access Control

The Analytics page is accessible only to users with the ACCESS_ANALYTICS permission. Based on the default permission matrix only Admin has this permission. Use the ProtectedRoute component from Sprint 3 to enforce this. Users without ACCESS_ANALYTICS see the Access Denied screen.

The Analytics sidebar icon must only appear for users with ACCESS_ANALYTICS. It uses the BarChart2 icon from lucide-react which was set as the placeholder in Sprint 1.

---

## Analytics Page Layout

The Analytics page uses a full content area layout with a tab navigation row at the top and the chart and metric content below it. There is no left sub-navigation panel.

The tab navigation row shows five tabs horizontally:

Summary tab (default active on page load)
Sales Analytics tab
Operational Analytics tab
Financial Risk Analytics tab
Inventory Insights tab

The active tab is highlighted with the accent color underline and white text. Inactive tabs use the muted text color. Clicking a tab switches the content area to show that section's charts and metrics.

### Global Filters Bar

Immediately below the tab navigation row, show a persistent global filters bar. This bar is always visible regardless of which tab is active. It contains:

A Date Range control showing preset buttons: Today, Yesterday, Last 7 Days, This Month, and a Custom option. The active preset is highlighted with the accent color. Custom opens two date pickers for from and to dates. The maximum custom range for Admin is 365 days. Show the currently active date range as a label below the presets: "Showing data from [from date] to [to date]" in muted text.

An Order Type filter shown as a segmented toggle or small button group: All, Dine-in, Takeaway, Delivery. Default is All.

A Payment Status filter shown as a segmented toggle: All, Paid, Not Paid. Default is All.

The filters apply to all five tabs simultaneously. When any filter changes, all visible charts and metrics refresh. Show a brief loading state on each chart individually rather than blocking the entire page.

A "Last updated: X mins ago" label on the right side of the filters bar. This shows the age of the cached data. If the cache is fresh (less than 1 minute old), show "Just now". Otherwise show "X mins ago". If the cache is older than 60 minutes, show "Cache expired — refreshing…" and trigger a cache rebuild.

A manual Refresh button (refresh icon) beside the last updated label. Clicking it forces a cache invalidation and rebuild regardless of TTL.

---

## Caching Architecture

All analytics data is served through a one-hour TTL cache. The cache is keyed by the combination of all active filters: date_from, date_to, order_type, and payment_status. Each unique filter combination has its own cached entry.

Implement the cache as a Map stored in the server process memory. The key is a string concatenation of the filter values, for example "2026-04-01_2026-04-13_ALL_ALL". The value is the computed analytics data for that filter combination along with the computed_at timestamp.

When an analytics endpoint is called, check whether a cache entry exists for the current filter combination and whether it is less than 60 minutes old. If yes, return the cached data immediately without querying the database. If no, run the aggregation queries, store the result in the cache map, and return the result.

Expose a server-side function called invalidateAnalyticsCache that clears all cached analytics entries. This function should be called automatically when any receipt is generated, voided, or reopened, because those actions change the underlying financial data. Wire this function call into the POST /api/orders/:id/bill endpoint from Sprint 12, the POST /api/receipts/:id/void endpoint from Sprint 13, and the POST /api/receipts/:id/save-reopened endpoint from Sprint 13.

The cache is in-memory only and does not persist across server restarts. On restart, the first analytics request for each filter combination will hit the database and rebuild the cache entry.

---

## Section A — Summary Tab

The Summary tab shows the highest-level snapshot metrics for the selected date range and filters. It is the default view and must load first when the Analytics page is opened.

### Metric Cards Row

Show six KPI metric cards in a two-row grid of three cards each. Each card uses the card background color and shows a large number as the primary value, a label below it, and a small trend indicator if applicable.

Total Sales card: the sum of total_amount from all receipts where status is not VOID, filtered by the active date range and payment status filter. Where a receipt has been reopened and revised, count only the latest version (the current receipt row, not the version snapshots). Show the value in the outlet currency symbol. Label: "Total Sales". Use the accent color for the number.

Total Orders card: the count of completed orders (status IN_PROCESS, COMPLETED, or BILLED) in the selected date range filtered by order type. Label: "Total Orders". Use the white color for the number.

Average Order Value card: Total Sales divided by Total Orders. Show as a currency value. Label: "Avg. Order Value". Use the white color.

Paid vs Not Paid Ratio card: show as a percentage — the percentage of receipts (by count) that are PAID out of all non-void receipts in the date range. For example "78% Paid". Below the percentage, show the raw counts in muted text: "[paid count] paid / [not paid count] unpaid". Label: "Payment Rate". Use the green color for percentages above 80%, yellow for 60 to 80%, and red for below 60%.

Reopened Receipts card: the count of receipts where the current version is greater than 1 or the status is REOPENED in the selected date range. Label: "Reopened Receipts". Use the yellow color for the number if greater than zero, muted color if zero.

Voided Receipts card: the count of receipts with status VOID in the selected date range. Label: "Voided Receipts". Use the red color for the number if greater than zero, muted color if zero.

### Empty State for Summary

If no data exists for the selected filters (no receipts in the date range), show all six metric cards with zero values and a notice below the cards in muted text: "No sales data found for the selected date range and filters. Try expanding the date range or changing the filters."

---

## Section B — Sales Analytics Tab

The Sales Analytics tab shows four visualizations using Recharts. All four charts are rendered on a single scrollable page within the tab.

### Sales Trend Line Chart

Show a Recharts LineChart with the x-axis representing time and the y-axis representing total revenue in the outlet currency.

The time granularity depends on the date range: for ranges up to 7 days, group by day and show the full date on the x-axis (e.g. "Apr 9"). For ranges of 8 to 31 days, group by day. For ranges over 31 days (Admin custom range), group by week with week labels.

The data points are the sum of total_amount for non-void receipts in each time bucket.

The line uses the accent color. The chart background uses the page background color. Grid lines use a very subtle lighter shade of the page background. The y-axis shows currency values rounded to the nearest whole rupee. Tooltips on hover show the exact date and exact revenue amount.

If the Order Type filter is set to All, show a single line for total revenue. If a specific order type is selected, still show a single line but for only that order type.

Chart heading: "Revenue Trend" in the yellow color. Below the heading in muted text: "Daily revenue for the selected period."

### Order Volume Trend Bar Chart

Show a Recharts BarChart with the same x-axis time grouping as the Sales Trend chart. The y-axis shows the count of orders. The bars use the blue color (--fg-blue). Tooltips show exact date and order count.

Chart heading: "Order Volume" in the yellow color.

### Order Type Distribution Donut Chart

Show a Recharts PieChart configured as a donut (inner radius set so the center is empty) showing the breakdown of orders by type (Dine-in, Takeaway, Delivery) for the selected date range. Each segment uses a distinct color: green for Dine-in, blue for Takeaway, yellow for Delivery.

In the center of the donut, show the total order count as a large number. Below the total, show "Total Orders" in muted text.

Below the donut, show a legend with each order type, its count, and its percentage of the total.

If the Order Type filter is set to a specific type, this chart shows 100% for that type and hides the others (or shows a simplified single-segment donut). A note below the chart: "Filter set to [order type] — distribution chart shows all types for comparison." Optionally, show the chart always based on unfiltered order type data regardless of the Order Type filter, since the donut's purpose is to show distribution which is meaningless if pre-filtered.

Chart heading: "Order Type Distribution" in the yellow color.

### Top 10 Selling Items Bar Chart

Show a Recharts BarChart with horizontal bars (layout = vertical in Recharts). The y-axis shows item names (item_name_snapshot from order_items truncated to 20 characters if too long). The x-axis shows the quantity sold (count of order_items rows grouped by item_name_snapshot, summed by quantity, excluding cancelled items).

Show the top 10 items only. Order bars from most sold at top to least sold at bottom. Each bar uses the accent color. Tooltips show the exact item name and quantity sold.

Below the chart, add a small toggle: "By Quantity" or "By Revenue". When By Revenue is selected, the x-axis switches to show total revenue generated by each item (sum of price_snapshot multiplied by quantity for each item_name_snapshot). The chart reorders bars accordingly. The axis label changes from "Units Sold" to "Revenue (Rs.)".

Chart heading: "Top 10 Selling Items" in the yellow color.

---

## Section C — Operational Analytics Tab

The Operational Analytics tab shows three metrics and one chart related to how efficiently the restaurant is running.

### Average Order Completion Time KPI Card

Calculate the average time between order created_at and completed_at (the timestamp set when status transitions to COMPLETED) for all orders in the date range that have a non-null completed_at. Include hold duration intentionally — if an order was held for 20 minutes and then resumed, the total time is still counted. This reflects real operational delays experienced by the customer.

Show the average as minutes and seconds, for example "18 min 24 sec". If the average is over an hour, show as hours, minutes, and seconds. Label: "Avg. Order Completion Time".

If no completed orders exist in the date range, show "No data" in muted text.

### Table Turnaround Time KPI Card

For dine-in orders only, calculate the average time from when the first order was created on a table to when the last receipt for that table session was generated. A session is defined as a continuous table occupancy period: all orders on the same table_id where the billed_at timestamps are within a reasonable window of each other (use a 4-hour window to group orders into sessions). This handles the case of a table being used for a long business dinner.

Show the average as minutes, for example "42 min". Label: "Avg. Table Turnaround". If the outlet type is QSR or Cloud Kitchen (no tables), show this card as "N/A — No table data" in muted text.

### Peak Hours Heatmap Bar Chart

Show a Recharts BarChart with the x-axis showing hours of the day from 0 to 23 (or formatted as 12am, 1am... 12pm, 1pm... 11pm) and the y-axis showing the total number of orders created in each hour bucket. Use the order created_at timestamp grouped by hour in the outlet configured timezone.

The bars use the accent color. Tooltips show the hour label and order count. Mark the bar for the peak hour (highest order count) with a slightly different shade or a star indicator.

Chart heading: "Peak Hours — Order Volume by Hour" in the yellow color. Below the heading in muted text: "Based on order creation times in the outlet timezone."

If the Order Type filter is active, filter the orders accordingly.

---

## Section D — Financial Risk Analytics Tab

The Financial Risk Analytics tab shows four visualizations that help the Admin identify potential fraud, errors, or financial anomalies.

### Payment Status Distribution Donut Chart

Show a Recharts PieChart donut showing the split between PAID and NOT_PAID receipts in the selected date range. Use green for PAID and red for NOT_PAID. Show the total amount outstanding (sum of total_amount for NOT_PAID receipts) inside or below the donut in the red color as: "Rs.[amount] outstanding."

Chart heading: "Payment Status Distribution" in the yellow color.

### Reopened Receipts Trend Bar Chart

Show a Recharts BarChart with the same time grouping as the Sales Trend chart. Each bar shows the count of receipts that were reopened (version greater than 1) in that time bucket. Use the yellow color for the bars.

If all bars are zero, show the empty state inside the chart area: "No reopened receipts in this period — financial records are clean." with a green checkmark icon.

Chart heading: "Reopened Receipts Trend" in the yellow color.

### Voided Receipts Trend Bar Chart

Same structure as the Reopened Receipts Trend chart but showing the count of voided receipts (status = VOID) in each time bucket. Use the red color for the bars.

If all bars are zero, show the empty state: "No voided receipts in this period." with a green checkmark icon.

Chart heading: "Voided Receipts Trend" in the yellow color.

### Discount Impact Summary

Show a set of four KPI metrics in a card row:

Total Discount Given: the sum of discount_amount from all non-void receipts in the date range where discount_amount is greater than zero. Show in the outlet currency.

Number of Discounted Bills: the count of non-void receipts with discount_amount greater than zero.

Average Discount Per Bill: Total Discount Given divided by Number of Discounted Bills. Show in outlet currency.

Discount as Percentage of Revenue: Total Discount Given divided by (Total Sales plus Total Discount Given, to represent what revenue would have been without discounts) multiplied by 100. Show as a percentage with one decimal place.

Each metric is shown in a small card with the yellow color for the value and the label in muted text below it.

---

## Section E — Inventory Insights Tab

The Inventory Insights tab shows two bar charts that give the Admin visibility into ingredient consumption and wastage patterns. These two datasets must be processed and displayed independently — they must never be combined or joined into a single view.

### Consumption by Ingredient Bar Chart

Show a Recharts BarChart with horizontal bars. The y-axis shows ingredient names. The x-axis shows the total quantity consumed in the selected date range. The data comes from stock_ledger entries with entry_type = DEDUCTION and reference_type = ORDER, filtered by the date range. Group by ingredient_id and sum the absolute value of quantity_change.

Apply the same display unit conversion from Sprint 14: show in kg if total consumption is 1000 or more grams, show in litres if 1000 or more ml.

Show the top 10 ingredients by consumption quantity. Order bars from most consumed at top to least consumed at bottom. Bars use the blue color. Tooltips show the exact ingredient name and consumption amount with the display unit.

If no consumption data exists for the date range, show the empty state: "No consumption data for this period. Consumption is recorded when orders are billed."

Chart heading: "Ingredient Consumption" in the yellow color.

### Wastage by Ingredient Bar Chart

Same structure as Consumption but using stock_ledger entries with entry_type = WASTAGE. The data comes from manual wastage entries logged by kitchen staff.

Bars use the red color to visually distinguish wastage from consumption. Same display unit conversion applies.

If no wastage data exists for the date range, show the empty state: "No wastage recorded in this period."

Chart heading: "Ingredient Wastage" in the yellow color.

A note below both charts in muted text: "Consumption and wastage data are shown independently. They are not combined or compared." This matches the critical implementation rule from the PRD.

---

## Loading States and Empty States

Every chart and metric in the Analytics module must have explicit loading and empty states.

Loading state: while the API call is in progress, show a skeleton placeholder in the shape of the chart or card. For line and bar charts, show a rectangular skeleton with animated shimmer. For donut charts, show a circular skeleton. For KPI cards, show a small rectangular skeleton. The skeletons use the card background color with a slightly lighter shimmer color.

Empty state: when data exists in the database but the selected filters return no matching records, show an empty state message centered inside the chart area. Use a chart icon in the muted color. Show the message "No data available for the selected filters." in muted text. Add a Clear Filters button that resets all filters to their defaults.

Error state: if an API call fails, show an error message inside the chart area: "Failed to load data. Click to retry." with a retry button that re-calls the API.

---

## Chart Tooltips and Interactivity

All charts must have interactive tooltips that appear on hover. Tooltips must use the modal background color as the background with white text. The tooltip content is chart-specific but always shows the exact value (not a rounded approximation) with the appropriate unit (currency symbol, count, percentage, or measurement unit).

All Recharts charts must have the ResponsiveContainer wrapper so they scale correctly to fit their parent container. Do not use fixed pixel widths for charts.

Recharts must be imported from the recharts package already in the project from Sprint 1. Use only the following chart types as specified in the technical requirements: Line, Bar, and Pie (configured as donut). Do not use any other Recharts chart types.

---

## API Endpoints for This Sprint

GET /api/analytics/overview — requires ACCESS_ANALYTICS permission. Accepts query parameters: date_from, date_to, order_type, payment_status. Returns all six Summary tab metrics in a single response. Uses the cache keyed by filter combination. Queries: receipts table for Total Sales, Reopened Receipts, and Voided Receipts. Orders table for Total Orders. Calculates AOV and Paid vs Not Paid Ratio from the receipt data.

GET /api/analytics/sales — requires ACCESS_ANALYTICS permission. Same filter parameters. Returns the time-series data for the Revenue Trend line chart and Order Volume bar chart. The time grouping (day vs week) is determined server-side based on the date range length. Also returns the order type distribution counts for the donut chart. Returns a combined response with revenue_trend array, order_volume_trend array, and order_type_distribution object.

GET /api/analytics/top-items — requires ACCESS_ANALYTICS permission. Same filter parameters plus a by parameter (quantity or revenue, default quantity). Returns the top 10 items with their names and the requested metric. Sources data from order_items joined with orders filtered by date range, excluding cancelled items (is_cancelled = 0) and orders with CANCELLED status.

GET /api/analytics/operational — requires ACCESS_ANALYTICS permission. Same filter parameters. Returns average_completion_time_seconds (null if no data), average_table_turnaround_seconds (null if no table data or non-dine-in outlet), and the peak_hours_data array with 24 entries (one per hour, 0 to 23) each containing the hour number and order count.

GET /api/analytics/financial-risk — requires ACCESS_ANALYTICS permission. Same filter parameters. Returns payment_status_distribution (paid count and amount, not paid count and amount), reopened_receipts_trend array (same time grouping as sales trend), voided_receipts_trend array, and discount_impact object (total_discount_amount, discounted_bills_count, average_discount, discount_percentage_of_revenue).

GET /api/analytics/inventory — requires ACCESS_ANALYTICS permission. Accepts date_from and date_to parameters only (no order_type or payment_status since inventory data is not filtered by order type). Returns consumption_by_ingredient array (top 10, sorted by quantity descending) and wastage_by_ingredient array (top 10, sorted by quantity descending). Each array entry contains ingredient_id, name, unit, and total_quantity. These two arrays are computed independently from separate ledger queries.

---

## Frontend State Management for Analytics

Create a dedicated analytics Zustand store. The store holds:

The currently active tab name so the selected tab persists when the user navigates away from Analytics and returns.

The currently active filter values: date_from, date_to, date_preset (Today, Yesterday, Last 7 Days, This Month, Custom), order_type, and payment_status.

The loaded data for each section, stored by filter combination key so previously loaded data can be shown instantly while a refresh is in progress.

Actions: setTab, setDateRange, setOrderType, setPaymentStatus, setData, and clearCache (for the manual refresh button).

When the Analytics page mounts, check the stored filter state and restore it. If no stored state exists, default to Today as the date range with All for both order type and payment status.

---

## What the App Should Look Like After This Sprint

When the Admin navigates to the Analytics page via the sidebar, they see the tab navigation and the global filters bar. The Summary tab loads by default showing the six KPI cards with loading skeletons that resolve to real data.

Changing the date range to Last 7 Days refreshes all six cards with updated values. The "Last updated: X mins ago" label shows when the cache was last built.

Switching to the Sales Analytics tab shows the Revenue Trend line chart with daily data points for the selected range, the Order Volume bar chart, the Order Type Distribution donut with counts and percentages, and the Top 10 Selling Items horizontal bar chart with the By Quantity / By Revenue toggle.

Switching to the Operational Analytics tab shows the completion time and table turnaround KPI cards and the Peak Hours bar chart with 24 hourly buckets showing the busiest trading hours.

Switching to the Financial Risk Analytics tab shows the Payment Status donut, the Reopened Receipts trend bars, the Voided Receipts trend bars, and the Discount Impact metrics. If no receipts have been reopened or voided, the green checkmark empty states show.

Switching to the Inventory Insights tab shows the Consumption and Wastage bar charts sourced independently from the stock ledger.

Clicking the manual Refresh button forces a cache invalidation and all data reloads.

All charts have functional hover tooltips showing exact values. All charts use the dark theme colors correctly.

There are no TypeScript errors and no console errors.

---

## Important Rules for This Sprint

Total Sales must only count the current (latest) version of each receipt. When a receipt is reopened and re-billed, the original total is superseded by the new total. Count only the total_amount on the current receipt row — not the snapshot totals in receipt_versions. The receipt_versions table is for audit only and must never contribute to revenue calculations.

The Consumption and Wastage datasets in the Inventory Insights tab must be sourced from completely independent SQL queries. Do not join them, do not aggregate them together, and do not subtract one from the other. Show them as two separate charts with a clear note that they are independent.

All analytics queries that touch the receipts table must filter out VOID receipts (WHERE status != 'VOID'). Voided receipts must never contribute to revenue, order counts, or discount calculations.

The cache TTL is 60 minutes. After 60 minutes the cache entry for that filter combination is considered stale. The next request for that combination rebuilds it. The manual Refresh button bypasses the TTL entirely and forces immediate rebuild.

All Recharts components must be wrapped in ResponsiveContainer. Never use fixed pixel widths. The charts must look correct at any screen width above 1024 pixels.

The analytics Zustand store must persist the active tab and filter values across navigation so the Admin can leave Analytics, do something else, and return to find their filters and tab still set as they left them.

Do not build the Local Sync Server, the Additional Charges and Custom Fields management, or the packaging configuration in this sprint. Those are built in Sprints 18, 19, and 20 respectively.
