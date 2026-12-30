# JASCO Steels ERP data on the live CRM: the steps

Written 29 Dec 2026, after the rehearsal on CRM TEST. Nothing here has been done on live.
Every step on live needs the user's yes; merging needs "approved, merge".

## Before the evening
1. Not waiting for the three Steels managers (user, 30 Dec 2026): customers are adjusted or assigned later. Do not lock the forecast.
2. Decided 29 Dec 2026: customers without a manager go to the area manager of their location
   (Jeddah Salah Ridwan, Riyadh Yahya Alawi, Dammam Ibrahim Al Sharif). Done on CRM TEST for 77 customers.
3. Merge feat/steels-live (30 Dec 2026: the ERP parts of feat/forecast-year-windows, WITHOUT the side menu, as the user asked).
   The app reads as before while the database files are missing.

## Database, in this order (evening, after a backup)
Before: save JASCO PVC's figures (lines, net per month, forecast totals).
1. forecast_source_windows.sql
2. erp_finish_batch_fast.sql
3. forecast_source_pack.sql
4. forecast_light_reads.sql
5. erp_month_totals.sql
6. erp_customer_regions.sql, then erp_build_month_totals() once for each of the 3 PVC files
7. erp_reconcile_fast.sql

After: PVC's figures must equal the saved ones. If not, use the ROLLBACK notes in each file and stop.

## Steels data
1. Customer pairs first (824 exact names, then the 77 area customers: 65 new, 7 linked, 5 owner set), so each uploaded line finds its customer at once.
   Live customers unchanged since 27 Dec 2026 (checked 30 Dec), so the pairs of CRM TEST are valid; check once more before use.
2. Owners for customers without a salesman (37 on the test copy): only if the user agrees.
3. Settings > ERP data > Upload, company JASCO Steels, files 1 to 5. Tick the company
   confirmation on the first file (the CRM knows no Steels codes yet).
4. Check: 207,071 lines, SAR 4,379,898,257.94, 5 files.
5. Reconcile each file, then run the forecast. Lock only when the managers agree.
6. Check JASCO PVC once more.

## Rehearsal on CRM TEST (largest file, 46,402 lines, rolled back)
| Step | Time |
| --- | --- |
| 500 lines | 0.8 s on average, 0.9 s at most (93 of them for this file) |
| Total the file | 0.1 s |
| Monthly totals | 1.0 s |
| Reconcile | 0.1 s (8.0 s before erp_reconcile_fast, over the limit) |

Not rehearsed: choosing the real file on the upload screen of this version.
To undo Steels on live: delete its files while they are pending. A reconciled file cannot be deleted in the app.
