# app-admin

Vlastita provjera administratora aplikacije (APP-ADMIN-PRIJAVA, migracija `20261223250000_app_admin_login.sql`): `app.my_app_admin()` daje vrijeme od kojeg je račun administrator aplikacije. Tko to jest, odlučuje baza (redak u `identity.app_admin` na snazi, koji piše samo vlasnik platforme izvan aplikacije); ZD401 i ZD403 postaju odbijanja, sve drugo se baca.
