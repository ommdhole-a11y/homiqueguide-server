# Employees in the admin panel

Admin > Employees. Each person gets an ID (HQ101, HQ102, ...) and a login by email or ID. They choose their own
password from a link that works once, for 2 days.

## Access

- One level per section: view, edit, or edit and delete. Company mail is given per address (read, or read and reply).
- The rules are in `src/lib/staff.js` and are asked by `requireAuth` on every request. A path that is in no section
  is refused for employees, so a new admin route is closed to them until it is added to `SECTIONS`.
- Only admins: Employees, the audit log, the list of mails the site sent, and sales settings (business details, sales on or off).
- Turning a login off works from the next click on. A change of access does as well.
- What an employee changed is in the audit log (`employee.change`) and under Activity on the Employees page.

## Adding a section

1. `SECTIONS` in `src/lib/staff.js`; 2. `PAGES` in `homiqueguide-admin/src/lib/access.js`; 3. `GETS` in `test/staff.test.js`.
