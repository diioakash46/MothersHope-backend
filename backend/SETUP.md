# Backend Server Setup Guide

## Prerequisites

- Node.js 16+ installed
- PostgreSQL 13+ installed
- PostGIS extension for PostgreSQL

## Installation Steps

### 1. Install Dependencies

```bash
cd backend
npm install
```

### 2. Setup PostgreSQL Database

```bash
# Create database
createdb mothershope

# Enable PostGIS extension
psql mothershope
```

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS pgcrypto;
```

### 3. Configure Environment

Create `.env` file in backend directory:

```env
PORT=3000
DATABASE_URL=postgresql://postgres:password@localhost:5432/mothershope

# JWT Secret for authentication
JWT_SECRET=your_secret_key_here

# Firebase credentials for push notifications
FIREBASE_PROJECT_ID=your_project_id
FIREBASE_PRIVATE_KEY=your_private_key
FIREBASE_CLIENT_EMAIL=your_client_email
```

### 4. Start the Server

**Development (with auto-reload):**
```bash
npm run dev
```

**Production:**
```bash
npm start
```

Server will start on http://localhost:3000

### 5. Test the API

```bash
# Health check
curl http://localhost:3000/api/v1/health

# Trigger emergency (test)
curl -X POST http://localhost:3000/api/v1/emergency/trigger \
  -H "Content-Type: application/json" \
  -d '{
    "latitude": 13.0827,
    "longitude": 80.2707,
    "accuracy": 10,
    "emergencyType": "MEDICAL",
    "severity": "CRITICAL"
  }'
```

## Database Schema

The server automatically creates these tables on first run:

- **users** - User profiles and responder info
- **emergency_alerts** - Active and historical emergencies
- **community_responders** - Responder assignments and status

## API Endpoints

### Emergency
- `POST /api/v1/emergency/trigger` - Trigger emergency
- `GET /api/v1/emergency/:alertId` - Get emergency details
- `GET /api/v1/emergency/:alertId/responders` - Get responders
- `POST /api/v1/emergency/:alertId/resolve` - Resolve emergency

### Responder
- `POST /api/v1/responder/accept/:alertId` - Accept emergency
- `PUT /api/v1/responder/status/:alertId` - Update status
- `POST /api/v1/responder/decline/:alertId` - Decline emergency

### WebSocket
- `ws://localhost:3000` - Real-time updates

## WebSocket Events

**Client → Server:**
```json
{
  "action": "subscribe",
  "alertId": "uuid"
}
```

**Server → Client:**
```json
{
  "event": "responder_accepted",
  "data": {
    "responderName": "Community Responder",
    "eta": 5
  }
}
```

## Connecting Android App to Backend

### For Emulator:
In `ApiClient.kt`, change BASE_URL to:
```kotlin
private const val BASE_URL = "http://10.0.2.2:3000/"
```

### For Physical Device:
1. Find your computer's local IP: `ipconfig` (Windows) or `ifconfig` (Mac/Linux)
2. Use that IP:
```kotlin
private const val BASE_URL = "http://192.168.1.100:3000/"
```

3. Make sure phone and computer are on same WiFi network

## Production Deployment

### Using Heroku:

```bash
# Install Heroku CLI
heroku login
heroku create mothers-hope-api

# Add PostgreSQL
heroku addons:create heroku-postgresql:hobby-dev

# Deploy
git push heroku main

# Get database URL
heroku config:get DATABASE_URL
```

### Using AWS:

1. Deploy to EC2 instance
2. Use RDS for PostgreSQL
3. Configure security groups
4. Use CloudWatch for monitoring

### Using Railway:

1. Connect GitHub repo
2. Add PostgreSQL database
3. Set environment variables
4. Deploy automatically

## Security Notes

- Enable HTTPS in production
- Add rate limiting
- Implement proper authentication (JWT)
- Validate all inputs
- Use prepared statements (already done)
- Enable CORS only for your app domain

## Monitoring

Add logging:
```javascript
const morgan = require('morgan');
app.use(morgan('combined'));
```

Add error tracking:
```javascript
const Sentry = require('@sentry/node');
Sentry.init({ dsn: 'your_sentry_dsn' });
```

## Scaling

- Use Redis for session management
- Implement message queue (RabbitMQ/Kafka)
- Add load balancer
- Use CDN for static assets
- Database replication for reads

## Troubleshooting

**Cannot connect to database:**
- Check PostgreSQL is running: `pg_isready`
- Verify credentials in .env
- Check database exists: `psql -l`

**WebSocket connection fails:**
- Check firewall settings
- Verify correct port
- Test with: `wscat -c ws://localhost:3000`

**API returns 500:**
- Check server logs
- Verify database connection
- Test database queries directly

## Next Steps

1. Implement JWT authentication
2. Add Firebase push notifications
3. Implement rate limiting
4. Add request validation
5. Set up monitoring/logging
6. Write unit tests
7. Deploy to production
