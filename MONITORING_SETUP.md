# Monitorizare dispozitiv kiosk fara cost Firebase

## Componenta implementata

- Electron trimite heartbeat pentru dispozitivul `kiosk-01` la fiecare 60 de secunde.
- GitHub Actions verifica dispozitivul la fiecare 10 minute.
- Dupa 10 minute fara heartbeat, dispozitivul este marcat `offline`.
- Email-ul este trimis o singura data la intrerupere.
- Cand heartbeat-ul revine, se trimite email de recuperare.
- Urmatoarea intrerupere genereaza din nou un singur email.

## Configurare GitHub

Creati aceste repository secrets:

```text
FIREBASE_SERVICE_ACCOUNT = continutul JSON al service account-ului
SENDGRID_API_KEY = cheia SendGrid
SENDGRID_FROM_EMAIL = senderul verificat in SendGrid
```

Destinatarii sunt configurati in `.github/scripts/check-device-health.py`.

## Configurare Firebase

Service account-ul din GitHub trebuie sa aiba cel putin permisiunea
`Cloud Datastore User` pentru citirea si scrierea documentului.

Aplicatia Electron poate scrie documentul prin REST API folosind cheia web Firebase.
Daca regulile Firestore permit doar utilizatori autentificati, adaugati o autentificare
Firebase pentru scrierea heartbeat-ului sau permiteti scrierea doar pentru documentele
`deviceStatus/kiosk-01` validelor.

Pentru un alt dispozitiv, setati `MONITOR_DEVICE_ID=kiosk-02` in mediul Windows.

## Executie

GitHub Actions ruleaza automat la fiecare 10 minute. Puteti rula verificarea imediat
din GitHub, in sectiunea `Actions -> Monitor kiosk devices -> Run workflow`.

Pentru a preveni emailuri multiple:

- prima lipsa a heartbeat-ului marcheaza dispozitivul `offline`;
- pana cand heartbeat-ul revine, verificarea nu mai trimite alt email offline;
- primul heartbeat dupa revenire trimite emailul de recuperare;
- urmatoarea intrerupere poate trimite din nou emailul offline.
