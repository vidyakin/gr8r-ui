---
slug: branches-separate-units-and-intercompany-erp
title: "Branches, Separate Legal Units & Intercompany in FutureERP: Scale Without UI Bloat"
seoTitle: "Multi-Branch Cost Centers, Separate Units & Intercompany ERP Accounting"
description: "How FutureERP handles multi-branch P&L and cash flow, separate legal units under a head organization, and Intercompany transfers with VGO consolidation — while staying completely out of the way for single-office teams."
keywords:
  - "multi-branch ERP accounting"
  - "cost center department reporting"
  - "intercompany ERP transfers"
  - "consolidated reporting without intercompany turnover"
  - "multi-entity ERP"
  - "separate legal units ERP"
industry: "Management & Finance"
date: "2026-12-07"
readTime: "5 min"
order: 12
modules: ["Core", "Finance", "Trade", "Analytics (OLAP)"]
---

Every growing trade or manufacturing business eventually hits the same three milestones: **tracking P&L and cash flow per branch**, **issuing compliant invoices from separate regional units under one legal entity**, and **moving inventory between sister companies (e.g., wholesale + retail or factory + trading house) without double-counting group revenue**.

Most enterprise ERPs force those fields on everyone from day one. In FutureERP, we split management and legal structures cleanly — and made every advanced contour **opt-in by default**.

## 1. Management Axis: Branches & Departments (Cost Centers)

In **Settings → Departments**, a single toggle enables **Department & Branch Accounting** (off by default). When off, documents, warehouses, and reports stay completely clean.

Once enabled:
- Every org-chart node supports a short **code** (`NYC`, `LON`), a **Branch / Cost Center** flag, and a **default organization**.
- Warehouses, cash registers, work centers, documents, and payments gain a **Department / Branch** field with smart auto-fill (*warehouse → cash register → work center → responsible employee's department*).
- Cash Flow (DDS) gains **Group by Department**, and **OLAP Analytics** unlocks the **Department** dimension and branch presets.
- Positions with **Department** record scope automatically restrict visibility to the user's branch and all its sub-departments across documents, payments, Cash Flow, and OLAP.

## 2. Legal Axis: Separate Units Under a Head Organization

In **Settings → Organizations**, any head company now has a **+ Separate Unit** action, rendered as a clean parent → child tree:
- **Tax ID, registration number, and tax regime** are inherited from the head organization and stay synced automatically.
- **Local tax office code (KPP), actual shipping address, numbering prefix** (e.g. `WEST-INV-2026-00001`), signatories, bank accounts, and cash desks remain independent per unit.
- Print forms automatically distinguish **Seller** (head organization with the unit's local tax code) from **Shipper / Consignor** (the separate unit's actual address).
- **OLAP Analytics** automatically exposes a **Head Organization** rollup dimension whenever separate units exist.

## 3. Group of Companies: Intercompany & Consolidation

When a workspace has **2 or more head legal entities**, an opt-in **Intercompany** panel appears in **Settings → Organizations**:
- **Per-organization stock ownership ledger** runs alongside physical warehouse stock, showing which legal entity owns how many units in shared warehouses.
- **Transfer rules** define pricing per *Seller → Buyer* pair: at cost, cost + markup %, or manual.
- **Intercompany Transfer documents** move legal ownership between entities (plus physical warehouse transfer when warehouses differ), generate compliant invoices/delivery notes, and record intercompany payables. Moves between a head company and its own separate unit remain regular internal stock transfers.
- **One-click Deficit Closing Assistant** detects negative ownership balances (where Entity B sold stock owned by Entity A) and generates draft transfers automatically.
- **Consolidated Reporting (Exclude Intercompany)** is enabled by default in OLAP and Cash Flow, eliminating internal transfers and internal payments so owners see true external revenue, margin, and group cash flow.
