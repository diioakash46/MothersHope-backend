// Mother's Hope Backend Server
// Node.js + Express + PostgreSQL

const express = require('express');
const cors = require('cors');
const http = require('http');
const WebSocket = require('ws');
const { Pool } = require('pg');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Middleware
app.use(cors());
app.use(express.json());

// PostgreSQL connection
const pool = new Pool({
    user: 'postgres',
    host: 'localhost',
    database: 'mothershope',
    password: 'your_password',
    port: 5432,
});

// WebSocket clients map
const clients = new Map();

// ============= Emergency Endpoints =============

/**
 * Trigger Emergency
 */
app.post('/api/v1/emergency/trigger', async (req, res) => {
    const { latitude, longitude, accuracy, emergencyType, severity, description } = req.body;
    const userId = req.user?.id || 'anonymous'; // TODO: Get from auth middleware
    
    try {
        // Create emergency alert
        const alertResult = await pool.query(
            `INSERT INTO emergency_alerts 
            (alert_id, user_id, alert_type, severity, latitude, longitude, accuracy, description, status, created_at)
            VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'ACTIVE', NOW())
            RETURNING alert_id`,
            [userId, emergencyType, severity, latitude, longitude, accuracy, description]
        );
        
        const alertId = alertResult.rows[0].alert_id;
        
        // Find nearby responders (within 2km)
        const respondersResult = await pool.query(
            `SELECT user_id, name, safety_score, verification_level,
                    ST_Distance(
                        ST_MakePoint($1, $2)::geography,
                        location::geography
                    ) as distance_meters
            FROM users
            WHERE ST_DWithin(
                ST_MakePoint($1, $2)::geography,
                location::geography,
                2000
            )
            AND is_responder = true
            AND profile_verified = true
            AND safety_score >= 70
            ORDER BY distance_meters
            LIMIT 10`,
            [longitude, latitude]
        );
        
        const responders = respondersResult.rows.map(r => ({
            responderId: r.user_id,
            userId: r.user_id,
            name: r.name,
            alertId: alertId,
            safetyScore: r.safety_score,
            verificationLevel: r.verification_level,
            distanceMeters: parseFloat(r.distance_meters),
            estimatedArrivalMin: Math.ceil(r.distance_meters / 83.33), // 5km/h walk
            status: 'NOTIFIED'
        }));
        
        // TODO: Send push notifications to responders
        // TODO: Notify police control room
        
        // Broadcast to WebSocket clients
        broadcastToNearby(latitude, longitude, {
            event: 'nearby_emergency',
            data: {
                alertId,
                emergencyType,
                severity,
                distance: '500m' // Calculate based on client location
            }
        });
        
        res.json({
            alertId,
            nearbyRespondersCount: responders.length,
            policeETA: 8, // TODO: Calculate actual police ETA
            responders: responders.slice(0, 5)
        });
        
    } catch (error) {
        console.error('Error triggering emergency:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

/**
 * Get Nearby Responders
 */
app.get('/api/v1/emergency/:alertId/responders', async (req, res) => {
    const { alertId } = req.params;
    
    try {
        const respondersResult = await pool.query(
            `SELECT cr.*, u.name, u.safety_score, u.verification_level
            FROM community_responders cr
            JOIN users u ON cr.user_id = u.user_id
            WHERE cr.alert_id = $1
            ORDER BY cr.created_at`,
            [alertId]
        );
        
        const responders = respondersResult.rows.map(r => ({
            responderId: r.responder_id,
            userId: r.user_id,
            name: r.name,
            alertId: r.alert_id,
            safetyScore: r.safety_score,
            verificationLevel: r.verification_level,
            distanceMeters: r.distance_meters || 0,
            estimatedArrivalMin: r.estimated_arrival_min || 0,
            status: r.status,
            latitude: r.latitude,
            longitude: r.longitude
        }));
        
        res.json({ responders });
        
    } catch (error) {
        console.error('Error getting responders:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

/**
 * Accept Emergency (Responder)
 */
app.post('/api/v1/responder/accept/:alertId', async (req, res) => {
    const { alertId } = req.params;
    const { estimatedArrivalMin, latitude, longitude } = req.body;
    const userId = req.user?.id || 'responder123'; // TODO: Get from auth
    
    try {
        // Create responder record
        await pool.query(
            `INSERT INTO community_responders 
            (responder_id, user_id, alert_id, status, estimated_arrival_min, latitude, longitude, created_at)
            VALUES (gen_random_uuid(), $1, $2, 'ACCEPTED', $3, $4, $5, NOW())`,
            [userId, alertId, estimatedArrivalMin, latitude, longitude]
        );
        
        // Get victim details
        const victimResult = await pool.query(
            `SELECT u.name, u.phone_number, ea.latitude, ea.longitude, ea.alert_type
            FROM emergency_alerts ea
            JOIN users u ON ea.user_id = u.user_id
            WHERE ea.alert_id = $1`,
            [alertId]
        );
        
        const victim = victimResult.rows[0];
        
        // Broadcast to victim via WebSocket
        broadcastToAlert(alertId, {
            event: 'responder_accepted',
            data: {
                responderName: 'Community Responder', // Don't expose responder identity yet
                eta: estimatedArrivalMin
            }
        });
        
        res.json({
            victimLatitude: victim.latitude,
            victimLongitude: victim.longitude,
            victimName: victim.name,
            victimPhone: victim.phone_number,
            emergencyDetails: victim.alert_type
        });
        
    } catch (error) {
        console.error('Error accepting emergency:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

/**
 * Update Responder Status
 */
app.put('/api/v1/responder/status/:alertId', async (req, res) => {
    const { alertId } = req.params;
    const { status, latitude, longitude } = req.body;
    const userId = req.user?.id || 'responder123';
    
    try {
        await pool.query(
            `UPDATE community_responders
            SET status = $1, latitude = $2, longitude = $3
            WHERE alert_id = $4 AND user_id = $5`,
            [status, latitude, longitude, alertId, userId]
        );
        
        // Broadcast update via WebSocket
        broadcastToAlert(alertId, {
            event: 'responder_status_update',
            data: { status, latitude, longitude }
        });
        
        res.json({ success: true, message: 'Status updated' });
        
    } catch (error) {
        console.error('Error updating status:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

/**
 * Resolve Emergency
 */
app.post('/api/v1/emergency/:alertId/resolve', async (req, res) => {
    const { alertId } = req.params;
    const { resolutionType, notes } = req.body;
    
    try {
        await pool.query(
            `UPDATE emergency_alerts
            SET status = 'RESOLVED', resolved_at = NOW(), resolution_notes = $1
            WHERE alert_id = $2`,
            [notes, alertId]
        );
        
        // Broadcast to all connected clients
        broadcastToAlert(alertId, {
            event: 'emergency_resolved',
            data: { alertId }
        });
        
        res.json({ success: true, message: 'Emergency resolved' });
        
    } catch (error) {
        console.error('Error resolving emergency:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// ============= WebSocket Handlers =============

wss.on('connection', (ws, req) => {
    console.log('WebSocket client connected');
    
    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);
            
            if (data.action === 'subscribe' && data.alertId) {
                // Subscribe client to alert updates
                if (!clients.has(data.alertId)) {
                    clients.set(data.alertId, new Set());
                }
                clients.get(data.alertId).add(ws);
                ws.alertId = data.alertId;
                
                console.log(`Client subscribed to alert: ${data.alertId}`);
            }
            
            if (data.action === 'location_update') {
                // Broadcast location update to other clients
                broadcastToAlert(ws.alertId, {
                    event: 'responder_location_update',
                    data: {
                        latitude: data.latitude,
                        longitude: data.longitude
                    }
                }, ws);
            }
        } catch (error) {
            console.error('WebSocket message error:', error);
        }
    });
    
    ws.on('close', () => {
        if (ws.alertId && clients.has(ws.alertId)) {
            clients.get(ws.alertId).delete(ws);
        }
        console.log('WebSocket client disconnected');
    });
});

/**
 * Broadcast message to all clients subscribed to an alert
 */
function broadcastToAlert(alertId, message, excludeWs = null) {
    if (clients.has(alertId)) {
        const messageStr = JSON.stringify(message);
        clients.get(alertId).forEach(client => {
            if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
                client.send(messageStr);
            }
        });
    }
}

/**
 * Broadcast to clients near a location (for new emergencies)
 */
function broadcastToNearby(latitude, longitude, message) {
    // TODO: Implement geospatial filtering
    const messageStr = JSON.stringify(message);
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(messageStr);
        }
    });
}

// ============= Database Schema =============

const createTablesSQL = `
-- Users table
CREATE TABLE IF NOT EXISTS users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_number VARCHAR(15) UNIQUE NOT NULL,
    name VARCHAR(100),
    email VARCHAR(100),
    profile_verified BOOLEAN DEFAULT FALSE,
    safety_score INTEGER DEFAULT 0,
    verification_level VARCHAR(20) DEFAULT 'BASIC',
    location GEOGRAPHY(POINT),
    last_active TIMESTAMP DEFAULT NOW(),
    is_responder BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT NOW()
);

-- Emergency alerts table
CREATE TABLE IF NOT EXISTS emergency_alerts (
    alert_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(user_id),
    alert_type VARCHAR(50),
    severity VARCHAR(20),
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    accuracy REAL,
    description TEXT,
    status VARCHAR(20) DEFAULT 'ACTIVE',
    created_at TIMESTAMP DEFAULT NOW(),
    resolved_at TIMESTAMP,
    resolution_notes TEXT
);

-- Community responders table
CREATE TABLE IF NOT EXISTS community_responders (
    responder_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(user_id),
    alert_id UUID REFERENCES emergency_alerts(alert_id),
    status VARCHAR(20) DEFAULT 'NOTIFIED',
    estimated_arrival_min INTEGER,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    distance_meters REAL,
    created_at TIMESTAMP DEFAULT NOW()
);

-- Create indexes
CREATE INDEX IF NOT EXISTS idx_users_location ON users USING GIST(location);
CREATE INDEX IF NOT EXISTS idx_alerts_created ON emergency_alerts(created_at DESC);
`;

// Initialize database
async function initializeDatabase() {
    try {
        await pool.query(createTablesSQL);
        console.log('Database tables created successfully');
    } catch (error) {
        console.error('Database initialization error:', error);
    }
}

// Start server
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Mother's Hope API server running on port ${PORT}`);
    initializeDatabase();
});

module.exports = app;
