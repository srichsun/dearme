"""Turn billing off for the project once the monthly budget is used up.

Google Cloud has no hard spending cap, so the budget publishes to Pub/Sub and
this function unlinks the billing account when cost reaches the budget. The
site goes down until billing is turned back on by hand.
"""
import base64
import json
import os
from functools import lru_cache

import functions_framework
from google.cloud import billing_v1

PROJECT_ID = os.environ["TARGET_PROJECT"]


def over_budget(message: dict) -> bool:
    return message.get("costAmount", 0) >= message.get("budgetAmount", float("inf"))


@lru_cache(maxsize=1)
def _client():
    return billing_v1.CloudBillingClient()


@functions_framework.cloud_event
def stop_billing(cloud_event):
    message = json.loads(base64.b64decode(cloud_event.data["message"]["data"]))
    if not over_budget(message):
        print(f"under budget: {message.get('costAmount')} / {message.get('budgetAmount')}")
        return

    client = _client()
    name = f"projects/{PROJECT_ID}"
    if not client.get_project_billing_info(name=name).billing_enabled:
        print("billing already off")
        return
    client.update_project_billing_info(
        name=name,
        project_billing_info=billing_v1.ProjectBillingInfo(billing_account_name=""),
    )
    print(f"billing turned off: {message.get('costAmount')} >= {message.get('budgetAmount')}")
