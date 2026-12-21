# Online Voting System

A web voting app with secret ballots, a voter list, timed elections and admin accounts. Built with Node.js, Express and MongoDB.

## Features

- **Secret ballots.** Who voted and what they chose are stored in separate collections with nothing linking them. Each choice is encrypted with AES-256-GCM.
- **Receipts.** After voting, a voter gets a random receipt ID and can check later that their ballot is counted.
- **Voter list.** Admins import voter IDs. Each voter gets a one-time registration code, stored only as a hash. Signing up needs the voter ID and the code, so fake accounts cannot vote.
- **Election times.** Each election has an opening and closing time. Status is upcoming, open or closed. Results can show live or only after closing.
- **Admin accounts.** Separate admin logins with a super admin role. No shared key.
- **Audit log.** Every admin action is written to a hash-chained log. A verify button detects edits or deletions.
- **Sessions.** Logout and password change cancel old tokens.
- **Protection.** Passwords hashed with scrypt, rate limits stored in MongoDB, strict security headers, image uploads checked by file content.
- **Admin panel.** Create elections, add and remove candidates with image upload, import voters, see results with a chart, read the audit log.

## Project layout

```
backend/   Node.js + Express server, database models, scripts and tests
  app.js        API routes
  server.js     starts the server
  models.js     MongoDB collections
  lib/          auth, ballots, audit log, rate limits, security headers
  scripts/      create-admin and migration
  test/         unit and API tests
src/       Frontend: HTML, CSS and JavaScript pages (served by the backend)
Dockerfile, docker-compose.yml, .github/   Docker and CI
```

## Setup

You need Node.js 18 or newer and a MongoDB database (local or Atlas).

```bash
cp .env.example .env     # in the project root, then fill in the values
cd backend
npm install
```

Make a ballot key and put it in `.env` as `BALLOT_KEY`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Keep this key safe. If it is lost or changed, existing ballots cannot be counted.

Create the first admin (it becomes the super admin) and start the server. Run these inside `backend/`:

```bash
npm run create-admin
npm start
```

Open `http://localhost:3000` for voters and `http://localhost:3000/admin.html` for admins.

Optional sample data (inside `backend/`): `npm run seed` creates a demo election. Set `SEED_DEMO_PASSWORD` first if you also want demo voters.

### Docker

```bash
export BALLOT_KEY=<your 64 character key>
docker compose up --build
```

This starts MongoDB and the app on port 3000. Create an admin with
`docker compose exec app node scripts/create-admin.js`.

### Upgrading from version 1

Version 2 changes the data layout. Back up your database, then run this inside `backend/`:

```bash
npm run migrate -- --closes-in-days=7
```

Add `--drop-legacy` to remove the old collections afterwards. The old `ADMIN_KEY` no longer exists; use admin accounts instead.

## Running an election

1. Log in to the admin panel and create an election with opening and closing times.
2. Add candidates (names, party, optional photo and logo).
3. In **Voters**, paste one `voter ID, name` per line and import. Download the codes and hand each voter their own code.
4. Voters sign up with their voter ID and code, then vote once while the election is open.
5. After closing, results show on both pages. Admins can verify the audit log.

If a voter forgets a password, an admin generates a reset code in the Voters tab.

## API

Voters: `POST /api/auth/signup`, `/login`, `/logout`, `/claim`, `/reset-password`; `GET /api/elections`, `/api/candidates`, `/api/vote/status`, `/api/receipt/:id`, `/api/results`; `POST /api/vote`.

Admins (Bearer token): `POST /api/admin/login`, `/logout`, `/change-password`, `/admins`, `/reset-code`, `/create-election`, `/update-election`, `/open-election`, `/close-election`, `/delete-election`, `/add-candidate`, `/delete-candidate`, `/upload-image`, `/voters/import`, `/voters/reissue-code`, `/voters/remove`; `GET /api/admin/me`, `/elections`, `/voters`, `/results`, `/audit`, `/audit/verify`.

Health check: `GET /api/health`.

## Security notes

- Secrets live in `.env`, which is git-ignored. Never commit it.
- Set `TRUST_PROXY=1` behind a proxy so rate limits use the real visitor address and HTTPS is detected.
- Serve the app over HTTPS in production. HSTS is sent only on secure requests.
- Admins can see who has voted, but not how anyone voted. Choices are only readable with the ballot key, so protect that key and the database.
- Email or phone verification is not built in. Identity is checked by the admin-controlled voter list and one-time codes.

## Tests

```bash
cd backend
npm test
```

Unit tests run anywhere. The API tests run when `MONGO_URI_TEST` points to a throwaway MongoDB database:

```bash
MONGO_URI_TEST=mongodb://127.0.0.1:27017/voting_test npm test   # inside backend/
```

GitHub Actions runs both on every pull request and builds the Docker image.

## Deploying

Any host that runs Node or Docker works, for example Render with a MongoDB Atlas database. Set `MONGO_URI`, `BALLOT_KEY`, `SESSION_SECRET` and `TRUST_PROXY=1`, and mount a persistent disk at `UPLOADS_DIR` so uploaded images survive restarts.

## License

ISC. See the [LICENSE](LICENSE) file.
