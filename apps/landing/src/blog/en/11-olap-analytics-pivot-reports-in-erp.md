---
slug: olap-analytics-pivot-reports-in-erp
title: "OLAP Analytics in FutureERP: Interactive Pivot Reports & Instant Document Drill-Down"
seoTitle: "Built-In OLAP Analytics & Pivot Tables in ERP: Sales, Cash Flow & Production"
description: "Explore FutureERP's built-in OLAP pivot builder: slice sales margin, cash flow (DDS), and production costs on the fly, reorder row hierarchies, drill down to source documents, and export to Excel."
keywords:
  - "ERP OLAP analytics"
  - "interactive pivot tables ERP"
  - "sales margin analysis"
  - "cash flow pivot report"
  - "production cost analytics"
  - "drill-down to source documents"
industry: "Analytics & BI"
date: "2026-12-07"
readTime: "5 min"
order: 11
modules: ["Analytics (OLAP)", "Trade", "Finance", "Production"]
---

Management reporting usually breaks at the exact same moment: a director asks for **"gross margin by product category and sales rep for last quarter"** or **"monthly cash outflows by expense item,"** while static ERP reports only group by one field. Teams end up exporting three CSVs into Excel and rebuilding pivot tables every single week.

FutureERP now includes a built-in **Analytics (OLAP)** module (**Data → Analytics**). Without installing a separate BI server, you can slice **Sales & Margin**, **Finance & Cash Flow**, and **Production** data on the fly, reorder multi-level hierarchies, drill down from any cell straight to source documents, and export to Excel in one click.

## Sales & Margin Cube: Slice Revenue and Profit Any Way You Need

The Sales cube aggregates posted sales shipments net of customer returns, pulling actual COGS directly from inventory valuation moves.

- **Rows (up to 4 hierarchy levels):** Product Category, Product, Customer, Sales Rep, Warehouse, Legal Entity, Document Type, or Time Period. Reorder levels instantly with the `<` / `>` arrows right on each chip.
- **Columns (up to 2 levels):** Month, Quarter, Year, Day, or any dimension—plus a one-click **Transpose** button to swap rows and columns.
- **Measures:** Revenue, Quantity, Discount, Document Count, Average Check, plus role-protected **COGS**, **Gross Profit**, and **Gross Margin %** (visible only to workspace owners and admins).

![Interactive OLAP Sales & Gross Profit pivot table in FutureERP](/blog/olap/sales-pivot.png)

Built-in presets (*Categories × Months*, *Sales Reps × Profit*, *Customers × Quarters*, *Warehouses × Categories*) and a quick **Period** selector (Current/Previous Month, Quarter, Year) let managers answer ad-hoc questions in seconds.

## Instant Cell Drill-Down Without Losing Your Pivot State

When you spot an unexpected number in a summary table, you shouldn't have to hunt for the underlying invoices manually.

Every non-empty value cell (and row total) in FutureERP OLAP is clickable. Clicking opens a wide **Drill-Down modal** right over the report:
- lists every source document and line item that formed that exact cell (date, document number, item/category, counterparty, quantity, amount, and cost);
- keeps your pivot configuration intact underneath when you close the modal;
- links each document number directly to its full record in a new tab.

![Drill-down modal showing underlying source documents for a pivot cell](/blog/olap/drilldown-modal.png)

## Finance & Cash Flow Cube: Track Inflows, Outflows, and Net Cash

Switch to the **Finance & Cash Flow** cube to analyze all posted cash and bank movements:
- **Dimensions:** Activity Group (Operating, Investing, Financing), Cash Flow Item, Cost Item, Direction (In/Out), Account Type (Bank, Cash Register, Accountable), specific Account, Counterparty, Organization, Project Object, and Investment Project.
- **Measures:** Inflow, Outflow, Net Cash Flow (with negative values highlighted), and Transaction Count.

![Finance and Cash Flow OLAP pivot analysis by item and month](/blog/olap/finance-pivot.png)

## Production Cube: Output, Defects, and Actual Unit Cost

The **Production** cube aggregates posted manufacturing releases across work centers, finished goods, stages, warehouses, and defect modes—tracking **Good Output**, **Total Output**, **Defect Qty & %**, **Actual Cost**, **Unit Cost**, **Planned Cost**, **Shift Allocations**, **Month-End Indirect Costs**, and **Defect Cost**.

## Enterprise Controls & Excel Export

- **Plan-level licensing:** `analytics` is a dedicated premium module that operators can toggle per plan or grant as an add-on.
- **Strict security:** workspace isolation, cost visibility rules, and field-level permissions are enforced on every OLAP and drill-down query.
- **One-click XLSX export:** download any active slice straight to Excel.
