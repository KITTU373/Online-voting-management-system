# Online Voting System

A secure, full-stack web application for online voting with support for multiple elections and real-time results tracking.

## Features

- **User Authentication**: Secure login system with username/password validation
- **Multiple Elections**: Support for multiple simultaneous elections (e.g., Andhra, Telangana)
- **Vote Casting**: Intuitive interface for users to cast votes
- **Results Dashboard**: View real-time voting results
- **Admin Panel**: Manage elections and candidates
- **MongoDB Integration**: Persistent data storage with MongoDB
- **CORS Support**: Cross-origin resource sharing enabled for local development

## Tech Stack

- **Backend**: Node.js with Express.js
- **Database**: MongoDB with Mongoose ODM
- **Frontend**: HTML5, CSS3, Vanilla JavaScript
- **Additional Libraries**: 
  - `cors` - Cross-Origin Resource Sharing
  - `dotenv` - Environment variable management
  - `nodemon` - Development server auto-reload

## Project Structure

```
online voting system/
├── server.js           # Express server and API endpoints
├── script.js          # Frontend voting logic
├── login.js           # Authentication logic
├── index.html         # Main voting dashboard
├── login.html         # Login page
├── admin.html         # Admin panel
├── style.css          # Stylesheet
├── seed.js            # Database seeding script
├── data.json          # Initial data for seeding
├── package.json       # Project dependencies
├── public/            # Static files
│   └── images/        # Image assets
└── README.md          # This file
```

## Installation

1. **Clone/Download the project**
   ```bash
   cd "online voting system"
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Set up environment variables**
   Create a `.env` file in the root directory:
   ```env
   PORT=3000
   MONGO_URI=mongodb://localhost:27017/online_voting
   ADMIN_KEY=secret123
   ```

4. **Ensure MongoDB is running**
   - Local MongoDB instance should be running on `localhost:27017`
   - Or update `MONGO_URI` to point to your MongoDB instance

## Getting Started

1. **Seed the database** (optional, if you have initial data)
   ```bash
   node seed.js
   ```

2. **Start the server**
   ```bash
   npm start
   ```
   Or with auto-reload during development:
   ```bash
   npx nodemon server.js
   ```

3. **Open in browser**
   - Navigate to `http://localhost:3000`
   - Or `http://127.0.0.1:5500` if using Live Server

## Usage

### User Workflow
1. **Login**: Enter credentials on the login page
2. **Select Election**: Choose from available elections
3. **Cast Vote**: Select a candidate and submit your vote
4. **View Results**: See real-time voting results after voting

### Admin Functions
- Access the admin panel at `/admin.html`
- Create and manage elections
- Add candidates to elections
- View voting statistics

## API Endpoints

- `POST /api/auth/register` - Register a new user
- `POST /api/auth/login` - User login
- `GET /api/elections` - Get all elections
- `GET /api/candidates/:electionId` - Get candidates for an election
- `POST /api/votes` - Cast a vote
- `GET /api/results/:electionId` - Get voting results

## Configuration

### Environment Variables
- `PORT` - Server port (default: 3000)
- `MONGO_URI` - MongoDB connection string
- `ADMIN_KEY` - Admin authentication key

### CORS Origins
Allowed origins are configured for local development:
- `http://127.0.0.1:5500`
- `http://localhost:5500`
- `null` (for file:// protocol)

## Development

### Running with Auto-Reload
```bash
npx nodemon server.js
```

### Database Management
- Seed database: `node seed.js`
- View data: Check MongoDB directly or through MongoDB Compass

## Browser Support

- Chrome/Chromium (recommended)
- Firefox
- Safari
- Edge

## License

ISC

## Author

Created for online voting purposes.

---

For issues or questions, please check the project files or contact the development team.
