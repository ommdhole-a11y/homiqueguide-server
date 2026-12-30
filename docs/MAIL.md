# Company mail and storage (admin panel)

- `contact@` is the only real mailbox (Hostinger). `support@`, `help@`, `content@`, `sales@` and `billing@` are aliases
  of it. The plan allows 5 aliases per mailbox, so these are all of them; privacy requests stay on `contact@`.
- `src/lib/mailbox.js` reads the inbox over IMAP every 2 minutes (read only) and files each mail by the address it was
  sent to. Marking read or done, or moving a mail, changes our database only. Attachments stay in the mailbox.
- Answers go out over SMTP as the chosen address; they are kept in our database, not in the mailbox's Sent folder.
- Access: admins see all. "People and access" adds a `mail_staff` account that opens only Mails, for chosen addresses.
  `requirePanel` lets it in, `requireAuth` refuses it.
- `mail_log` lists what the website sent (address and subject only, 90 days).
- A new address: make the alias at Hostinger, then add it to `BOXES`.
- Storage page: `src/lib/storageUsage.js`; Cloudinary's own figures are asked at most every 10 minutes.
