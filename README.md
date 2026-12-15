# Recharge prepaid worker

Single store, single Node 24 process, MongoDB jobs collection. No UI.
Run npm ci with Node 24. Use .env.example for local setup and npm start.
Supply SHOP (the myshopify.com domain), SHOPIFY_CLIENT_ID and
SHOPIFY_CLIENT_SECRET from an installed Shopify Dev Dashboard app owned by
the same organization as the store. The worker exchanges credentials for an
Admin token in memory and renews it automatically. WEBHOOK_SECRET defaults
to the app secret. Set it separately for a different webhook signing key.
RECHARGE_TOKEN is still required.

Use MONGODB_URI and MONGODB_DB for a dedicated database per store and
environment. The default URI targets local MongoDB. For hosted deployments
configure Atlas or a reachable MongoDB server with readWrite access to that
database. The jobs collection uses the Shopify order ID as its primary key.
Run npm test for unit tests. Set TEST_MONGODB_URI to a local test server to
include the integration test, which creates and removes a random test database.
PLANS maps real numeric Shopify selling plan IDs to months, e.g.
PLANS='{"101":3,"102":6,"103":12}'
Configure Recharge prepaid plans for monthly shipping, one charge total and upfront payment.
Set TIMEZONE to the warehouse time zone. The theme must submit
properties[Start month] as YYYY-MM on the prepaid line. Restrict checkout to one
configured prepaid line per order, future months only. Ordinary items may accompany it.
Only Shopify web checkout orders with source_name web are processed.

Expose POST /webhooks/orders-paid over HTTPS for Shopify orders/paid with the
matching signing secret. Use read_orders, read_products, read_all_orders for
orders older than 60 days, and fulfillment order read/write access for the
locations involved. Use Recharge v2 read_orders and write_orders.
Ensure token validity for the full term. Also grant write_orders, read_locations
and merchant-managed fulfillment write access. Configure MASTER_LOCATION_ID with
the numeric Shopify location ID only after confirming your warehouse exclusion.
Use TIMEZONE=America/Los_Angeles to match the picker.

## Master and shipments

Test store first. Only enable on new subscriptions. Review existing jobs before
migration as pending jobs may gain a clone.
The paid order stays held. Recharge v2 clones one queued subscription order
for the first pick day. The remaining orders are shifted before cloning.
Inspect Recharge to verify N zero-dollar shipments and no renewal. A lost
clone response is reconciled by schedule. If no clone appears after an error,
inspect Recharge manually before resetting cloneRequested. Do not replay blindly.

Warehouse must exclude the original prepaid line from checkout onward,
including the gap before the hold and between release and completion.
Tags are asynchronous. Do not use order tags alone to route mixed carts.
Use a non-inventory-tracked club SKU or arrange separate inventory accounting.
The master and shipments share the same variant. The backend does not swap
fruit SKUs. Verify taxes, stock, shipping charges and customer emails in staging.

MG: Master and MG: Do not ship identify the paid record. MG: Active becomes
MG: Complete after all N distinct Shopify children show FULFILLED.
MG: Shipment orders include master name, sequence and pick date. Their state
changes from MG: Awaiting fulfillment to MG: Fulfilled. Checks run every ten
minutes from first pick, subject to API delays. Completion releases only this
app's hold and fulfills only the master line without a notification. If a
completion call fails check warehouse exclusion immediately. Other holds
block completion. Without MASTER_LOCATION_ID completion stays blocked.

Pick-days.json repeats each calendar year. Restart after edits. Saved dates
remain unchanged. Monitor stderr and MongoDB jobs with state retry. Handle refunds,
cancellations, failed holds, missed dates and order edits manually in both
systems. Cancelled masters stop polling but do not cancel Recharge orders.
No automatic rollback of partially applied schedules.

After three consecutive errors on a recognized master, the worker attempts
to tag MG: Review. Verify failures in logs even when tagging is unavailable.
