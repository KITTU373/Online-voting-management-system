# Online Voting System

A full-stack web app for online voting. Voters sign up, log in, cast one vote per election and then watch live results. An admin panel creates elections and candidates.

## Features

- **Accounts**: sign up and log in. Passwords are stored as salted scrypt hashes.
- **Multiple elections**: pick an election from a dropdown.
- **One vote per election**: enforced by a unique database index, and by the server, which takes your name from your login token.
- **Live results**: after you vote, a results panel shows votes, percentages, the leading candidate and your own choice. It refreshes every 5 seconds. Your vote is remembered if you reload the page.
- **Admin panel** (`/admin.html`): create elections, add candidates and view a pie chart of the results.

## Tech stack

- **Backend**: Node.js, Express 5
- **Database**: MongoDB with Mongoose
- **Frontend**: HTML, CSS and plain JavaScript

## Project structure

```
├── server.js          Express server and API
├── models.js          Mongoose models (shared with seed.js)
├── lib/auth.js        Password hashing and login tokens
├── seed.js            Adds a sample election
├── test/              Tests for hashing and tokens
├── public/            Everything the browser loads
│   ├── index.html     Voting page and live results
│   ├── login.html     Sign in and sign up
│   ├── admin.html     Admin panel
│   ├── script.js      Voting page logic
│   ├── login.js       Login page logic
│   ├── common.js      Shared settings
│   ├── style.css
│   └── images/        Candidate and party images
├── .env.example       Template for your .env
└── package.json
```

## Setup

1. Install Node.js 18 or newer and MongoDB.

2. Install the packages:

   ```bash
   npm install
   ```

3. Create your settings file and edit it:

   ```bash
   cp .env.example .env
   ```

   | Variable | Required | Meaning |
   | --- | --- | --- |
   | `ADMIN_KEY` | Yes | Password for the admin panel. At least 12 characters. The server will not start with a short key or the old default. |
   | `MONGO_URI` | No | MongoDB address. Default `mongodb://127.0.0.1:27017/online_voting`. |
   | `PORT` | No | Server port. Default `3000`. |
   | `SESSION_SECRET` | No | Signs login tokens. If empty, a random one is made at each start and everyone has to log in again. |
   | `ALLOWED_ORIGINS` | No | Extra browser origins allowed to call the API, comma separated. |

   Never commit `.env`. It is listed in `.gitignore`.

4. Make sure MongoDB is running.

5. Optional: add a sample election.

   ```bash
   npm run seed
   ```

   The seed only runs on an empty database. `node seed.js --reset` deletes all users, elections, candidates and votes first. To also create two demo voters (`voter1` and `voter2`), set `SEED_DEMO_PASSWORD` to a password of 8 or more characters before seeding.

6. Start the server:

   ```bash
   npm start
   ```

   For auto-reload while developing, use `npm run dev`.

7. Open `http://localhost:3000`.

## Using the app

**Voters**

1. Sign up (username 3-30 characters of letters, numbers, `.`, `-` or `_`; password 8 or more characters), then sign in.
2. Choose an election and press **Vote** on a candidate. You cannot change your vote.
3. Live results appear below the candidates and update automatically.

**Admin**

1. Open `/admin.html` and enter your `ADMIN_KEY`.
2. Create an election, then add candidates. Put image files in `public/images` and type only the file name.
3. Pick an election and press **Load Pie Chart** to see the results.

## API

Voter routes need the header `Authorization: Bearer <token>`, which `POST /api/auth/login` returns. Admin routes need the header `x-admin-key: <ADMIN_KEY>`.

| Method and path | Access | Purpose |
| --- | --- | --- |
| `POST /api/auth/signup` | Public | Create an account |
| `POST /api/auth/login` | Public | Log in and get a token |
| `GET /api/elections` | Public | List elections |
| `GET /api/candidates?electionId=` | Public | List candidates for an election |
| `POST /api/vote` | Voter | Cast a vote |
| `GET /api/vote/status?electionId=` | Voter | Whether you have voted, and for whom |
| `GET /api/results/user?electionId=` | Voter, after voting | Live results |
| `GET /api/results?electionId=` | Admin | Results for the admin panel |
| `POST /api/admin/create-election` | Admin | Create an election |
| `POST /api/admin/add-candidate` | Admin | Add a candidate |
| `POST /api/admin/delete-candidate` | Admin | Remove a candidate that has no votes |

## Security notes

- Passwords are hashed with scrypt. Accounts created before hashing was added still work and are upgraded the first time they log in.
- Login accepts text only, and failed attempts are limited to 10 per 15 minutes for each IP address and username.
- Login tokens are signed and expire after 2 hours.
- The admin key is compared in constant time and is never sent in a URL.
- The page code builds elements with text, so candidate names cannot inject HTML.
- An earlier version of this project committed its `.env` file, which held the old default admin key. Git history still contains it, so use a new `ADMIN_KEY` and never reuse the old one.

## Tests

```bash
npm test
```

Runs the tests for password hashing and login tokens with Node's built-in test runner.

## License

ISC
