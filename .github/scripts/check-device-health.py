import json
import os
import sys
import time

from google.cloud import firestore
from google.oauth2 import service_account
from sendgrid import SendGridAPIClient
from sendgrid.helpers.mail import Mail


DEVICE_ID = os.environ.get("MONITOR_DEVICE_ID", "kiosk-01").strip()
THRESHOLD_MS = int(os.environ.get("OFFLINE_THRESHOLD_MINUTES", "10")) * 60 * 1000
RECIPIENTS = [
    "malinabondre3@gmail.com",
    "andreicimpean08@gmail.com",
]


def firestore_client():
    service_account_json = os.environ.get("FIREBASE_SERVICE_ACCOUNT", "").strip()
    if not service_account_json:
        raise RuntimeError("FIREBASE_SERVICE_ACCOUNT is missing")

    account = json.loads(service_account_json)
    credentials = service_account.Credentials.from_service_account_info(
        account,
        scopes=["https://www.googleapis.com/auth/cloud-platform"],
    )
    return firestore.Client(
        project=account["project_id"],
        credentials=credentials,
    )


def send_email(subject, text):
    api_key = os.environ.get("SENDGRID_API_KEY", "").strip()
    from_email = os.environ.get("SENDGRID_FROM_EMAIL", "").strip()

    if not api_key:
        raise RuntimeError("SENDGRID_API_KEY is missing")
    if not from_email:
        raise RuntimeError("SENDGRID_FROM_EMAIL is missing")

    message = Mail(
        from_email=from_email,
        to_emails=RECIPIENTS,
        subject=subject,
        plain_text_content=text,
    )
    SendGridAPIClient(api_key).send(message)


def main():
    db = firestore_client()
    ref = db.collection("deviceStatus").document(DEVICE_ID)
    snapshot = ref.get()

    if not snapshot.exists:
        print(f"{DEVICE_ID}: document not found; no alert sent")
        return

    data = snapshot.to_dict()
    last_heartbeat = data.get("lastHeartbeatMillis")
    status = data.get("status", "unknown")
    alert_state = data.get("alertState")
    now_ms = int(time.time() * 1000)

    if not isinstance(last_heartbeat, int):
        print(f"{DEVICE_ID}: lastHeartbeatMillis missing")
        return

    is_stale = now_ms - last_heartbeat >= THRESHOLD_MS

    if is_stale:
        should_send_offline = status != "offline" or alert_state == "offlineAlertFailed"
        if should_send_offline:
            ref.set(
                {
                    "status": "offline",
                    "offlineSinceMillis": last_heartbeat,
                    "alertState": "offlineAlertSending",
                    "updatedAtMillis": now_ms,
                },
                merge=True,
            )

            try:
                send_email(
                    f"ALERTA: dispozitivul {DEVICE_ID} este offline",
                    (
                        f"Dispozitivul {DEVICE_ID} nu a trimis heartbeat "
                        f"de peste 10 minute.\n"
                        f"Ultimul heartbeat: {time.strftime('%Y-%m-%d %H:%M:%S UTC', time.gmtime(last_heartbeat / 1000))}\n"
                        "Verificati alimentarea, internetul si aplicatia Electron."
                    ),
                )
                ref.set(
                    {
                        "alertState": "offlineAlertSent",
                        "alertSentAtMillis": now_ms,
                    },
                    merge=True,
                )
                print(f"{DEVICE_ID}: offline alert sent")
            except Exception as error:
                ref.set(
                    {
                        "alertState": "offlineAlertFailed",
                        "alertError": str(error)[:500],
                        "updatedAtMillis": now_ms,
                    },
                    merge=True,
                )
                print(f"{DEVICE_ID}: offline alert failed: {error}", file=sys.stderr)
        else:
            print(f"{DEVICE_ID}: already offline; no duplicate alert")
        return

    should_send_recovery = (
        status == "offline"
        or alert_state == "offlineAlertSent"
        or alert_state == "recoveryAlertFailed"
    )
    if should_send_recovery:
        ref.set(
            {
                "status": "online",
                "alertState": "recoveryAlertSending",
                "recoveredAtMillis": now_ms,
            },
            merge=True,
        )

        try:
            send_email(
                f"RECUPERARE: dispozitivul {DEVICE_ID} este din nou online",
                (
                    f"Dispozitivul {DEVICE_ID} transmite din nou heartbeat.\n"
                    f"Recuperat la: {time.strftime('%Y-%m-%d %H:%M:%S UTC', time.gmtime(now_ms / 1000))}"
                ),
            )
            ref.set(
                {
                    "status": "online",
                    "alertState": "recoveryAlertSent",
                },
                merge=True,
            )
            print(f"{DEVICE_ID}: recovery alert sent")
        except Exception as error:
            ref.set(
                {
                    "status": "offline",
                    "alertState": "recoveryAlertFailed",
                    "alertError": str(error)[:500],
                    "updatedAtMillis": now_ms,
                },
                merge=True,
            )
            print(f"{DEVICE_ID}: recovery alert failed: {error}", file=sys.stderr)
    else:
        print(f"{DEVICE_ID}: online; no alert")


if __name__ == "__main__":
    main()
