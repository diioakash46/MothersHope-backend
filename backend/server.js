// Mother's Hope Backend Server
// Node.js + Express + PostgreSQL (with automatic local JSON store fallback) + Web Dashboard

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');
const { Pool } = require('pg');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// PostgreSQL connection (supports DATABASE_URL or individual PG* env vars)
const pool = new Pool(
    process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL }
        : {
              user: process.env.PGUSER || 'postgres',
              host: process.env.PGHOST || 'localhost',
              database: process.env.PGDATABASE || 'mothershope',
              password: process.env.PGPASSWORD || 'postgres',
              port: Number(process.env.PGPORT || 5432),
          }
);

const DATA_FILE = path.join(__dirname, 'data.json');
let useLocalStore = false;

function loadLocalStore() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        }
    } catch (err) {
        console.error('Failed to read local store:', err.message);
    }
    return { users: [], emergency_alerts: [], community_responders: [], sessions: {} };
}

function saveLocalStore(store) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), 'utf8');
}

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(':')) return false;
    const [salt, key] = storedHash.split(':');
    const keyBuf = Buffer.from(key, 'hex');
    const derivedBuf = crypto.scryptSync(String(password), salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

const activeTokens = new Map();

function getAuthUser(req) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) return null;
    if (activeTokens.has(token)) return activeTokens.get(token);
    if (useLocalStore) {
        const store = loadLocalStore();
        const userId = store.sessions?.[token];
        if (userId) {
            return store.users.find(u => u.user_id === userId) || null;
        }
    }
    return null;
}

function haversineMeters(lat1, lon1, lat2, lon2) {
    if ([lat1, lon1, lat2, lon2].some(v => typeof v !== 'number' || Number.isNaN(v))) return 0;
    const R = 6371000;
    const toRad = d => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function normalizeUuid(value) {
    return typeof value === 'string' && UUID_REGEX.test(value) ? value : null;
}

// WebSocket clients map
const clients = new Map();

// ============= Health Check =============

app.get('/api/v1/health', async (req, res) => {
    if (useLocalStore) {
        return res.json({
            status: 'ok',
            database: 'local-json-fallback',
            timestamp: new Date().toISOString(),
        });
    }
    try {
        await pool.query('SELECT 1');
        res.json({ status: 'ok', database: 'connected', timestamp: new Date().toISOString() });
    } catch (error) {
        res.status(503).json({ status: 'degraded', database: 'disconnected', error: error.message });
    }
});

// ============= Emergency Endpoints =============

/**
 * List Active Emergencies (for Web Dashboard)
 */
app.get('/api/v1/emergency', async (req, res) => {
    if (useLocalStore) {
        const store = loadLocalStore();
        const alerts = [...store.emergency_alerts]
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
            .slice(0, 50);
        return res.json({ alerts });
    }
    try {
        const result = await pool.query(
            `SELECT alert_id, user_id, alert_type, severity, latitude, longitude, accuracy, description, status, created_at
             FROM emergency_alerts
             ORDER BY created_at DESC
             LIMIT 50`
        );
        res.json({ alerts: result.rows });
    } catch (error) {
        console.error('Error listing emergencies:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

/**
 * Trigger Emergency
 */
app.post('/api/v1/emergency/trigger', async (req, res) => {
    const { latitude, longitude, accuracy, emergencyType, severity, description } = req.body;
    const authUser = getAuthUser(req);
    const userId = normalizeUuid(authUser?.user_id || req.user?.id || req.body.userId);

    if (useLocalStore) {
        const store = loadLocalStore();
        const alertId = crypto.randomUUID();
        const alert = {
            alert_id: alertId,
            user_id: userId,
            alert_type: emergencyType || 'SOS',
            severity: severity || 'HIGH',
            latitude: Number(latitude),
            longitude: Number(longitude),
            accuracy: accuracy != null ? Number(accuracy) : 10,
            description: description || '',
            status: 'ACTIVE',
            created_at: new Date().toISOString(),
        };
        store.emergency_alerts.push(alert);

        const responders = store.users
            .filter(u => u.is_responder && u.profile_verified && (u.safety_score || 0) >= 70)
            .map(u => {
                const distanceMeters = haversineMeters(
                    Number(latitude),
                    Number(longitude),
                    Number(u.latitude),
                    Number(u.longitude)
                );
                return {
                    responderId: u.user_id,
                    userId: u.user_id,
                    name: u.name,
                    alertId,
                    safetyScore: u.safety_score,
                    verificationLevel: u.verification_level,
                    distanceMeters,
                    estimatedArrivalMin: Math.ceil(distanceMeters / 83.33),
                    status: 'NOTIFIED',
                };
            })
            .filter(r => r.distanceMeters <= 2000)
            .sort((a, b) => a.distanceMeters - b.distanceMeters)
            .slice(0, 10);

        saveLocalStore(store);

        broadcastToNearby(latitude, longitude, {
            event: 'nearby_emergency',
            data: { alertId, emergencyType: alert.alert_type, severity: alert.severity, distance: '500m' },
        });

        return res.json({
            alertId,
            nearbyRespondersCount: responders.length,
            policeETA: 8,
            responders: responders.slice(0, 5),
        });
    }

    try {
        const alertResult = await pool.query(
            `INSERT INTO emergency_alerts 
            (alert_id, user_id, alert_type, severity, latitude, longitude, accuracy, description, status, created_at)
            VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'ACTIVE', NOW())
            RETURNING alert_id`,
            [userId, emergencyType, severity, latitude, longitude, accuracy, description]
        );

        const alertId = alertResult.rows[0].alert_id;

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
            estimatedArrivalMin: Math.ceil(r.distance_meters / 83.33),
            status: 'NOTIFIED',
        }));

        broadcastToNearby(latitude, longitude, {
            event: 'nearby_emergency',
            data: { alertId, emergencyType, severity, distance: '500m' },
        });

        res.json({
            alertId,
            nearbyRespondersCount: responders.length,
            policeETA: 8,
            responders: responders.slice(0, 5),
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

    if (useLocalStore) {
        const store = loadLocalStore();
        const responders = store.community_responders
            .filter(cr => cr.alert_id === alertId)
            .map(cr => {
                const user = store.users.find(u => u.user_id === cr.user_id) || {};
                return {
                    responderId: cr.responder_id,
                    userId: cr.user_id,
                    name: user.name || 'Community Responder',
                    alertId: cr.alert_id,
                    safetyScore: user.safety_score || 85,
                    verificationLevel: user.verification_level || 'STANDARD',
                    distanceMeters: cr.distance_meters || 0,
                    estimatedArrivalMin: cr.estimated_arrival_min || 0,
                    status: cr.status,
                    latitude: cr.latitude,
                    longitude: cr.longitude,
                };
            });
        return res.json({ responders });
    }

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
            longitude: r.longitude,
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
    const userId = normalizeUuid(req.user?.id || req.body.userId);

    if (useLocalStore) {
        const store = loadLocalStore();
        const alert = store.emergency_alerts.find(a => a.alert_id === alertId);
        if (!alert) {
            return res.status(404).json({ success: false, message: 'Emergency not found' });
        }
        store.community_responders.push({
            responder_id: crypto.randomUUID(),
            user_id: userId,
            alert_id: alertId,
            status: 'ACCEPTED',
            estimated_arrival_min: estimatedArrivalMin || 5,
            latitude,
            longitude,
            created_at: new Date().toISOString(),
        });
        saveLocalStore(store);

        const victim = store.users.find(u => u.user_id === alert.user_id) || {};
        broadcastToAlert(alertId, {
            event: 'responder_accepted',
            data: { responderName: 'Community Responder', eta: estimatedArrivalMin || 5 },
        });
        return res.json({
            victimLatitude: alert.latitude,
            victimLongitude: alert.longitude,
            victimName: victim.name || 'User',
            victimPhone: victim.phone_number || '',
            emergencyDetails: alert.alert_type,
        });
    }

    try {
        await pool.query(
            `INSERT INTO community_responders 
            (responder_id, user_id, alert_id, status, estimated_arrival_min, latitude, longitude, created_at)
            VALUES (gen_random_uuid(), $1, $2, 'ACCEPTED', $3, $4, $5, NOW())`,
            [userId, alertId, estimatedArrivalMin, latitude, longitude]
        );

        const victimResult = await pool.query(
            `SELECT u.name, u.phone_number, ea.latitude, ea.longitude, ea.alert_type
            FROM emergency_alerts ea
            LEFT JOIN users u ON ea.user_id = u.user_id
            WHERE ea.alert_id = $1`,
            [alertId]
        );

        const victim = victimResult.rows[0] || {};

        broadcastToAlert(alertId, {
            event: 'responder_accepted',
            data: { responderName: 'Community Responder', eta: estimatedArrivalMin },
        });

        res.json({
            victimLatitude: victim.latitude,
            victimLongitude: victim.longitude,
            victimName: victim.name || 'User',
            victimPhone: victim.phone_number || '',
            emergencyDetails: victim.alert_type,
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
    const userId = normalizeUuid(req.user?.id || req.body.userId);

    if (useLocalStore) {
        const store = loadLocalStore();
        const cr = store.community_responders.find(
            r => r.alert_id === alertId && (!userId || r.user_id === userId)
        );
        if (cr) {
            cr.status = status;
            cr.latitude = latitude;
            cr.longitude = longitude;
            saveLocalStore(store);
        }
        broadcastToAlert(alertId, {
            event: 'responder_status_update',
            data: { status, latitude, longitude },
        });
        return res.json({ success: true, message: 'Status updated' });
    }

    try {
        await pool.query(
            `UPDATE community_responders
            SET status = $1, latitude = $2, longitude = $3
            WHERE alert_id = $4 AND user_id = $5`,
            [status, latitude, longitude, alertId, userId]
        );

        broadcastToAlert(alertId, {
            event: 'responder_status_update',
            data: { status, latitude, longitude },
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
    const { notes } = req.body;

    if (useLocalStore) {
        const store = loadLocalStore();
        const alert = store.emergency_alerts.find(a => a.alert_id === alertId);
        if (alert) {
            alert.status = 'RESOLVED';
            alert.resolved_at = new Date().toISOString();
            alert.resolution_notes = notes || '';
            saveLocalStore(store);
        }
        broadcastToAlert(alertId, { event: 'emergency_resolved', data: { alertId } });
        return res.json({ success: true, message: 'Emergency resolved' });
    }

    try {
        await pool.query(
            `UPDATE emergency_alerts
            SET status = 'RESOLVED', resolved_at = NOW(), resolution_notes = $1
            WHERE alert_id = $2`,
            [notes, alertId]
        );

        broadcastToAlert(alertId, { event: 'emergency_resolved', data: { alertId } });
        res.json({ success: true, message: 'Emergency resolved' });
    } catch (error) {
        console.error('Error resolving emergency:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

/**
 * Get Emergency Details
 */
app.get('/api/v1/emergency/:alertId', async (req, res) => {
    const { alertId } = req.params;

    if (useLocalStore) {
        const store = loadLocalStore();
        const alert = store.emergency_alerts.find(a => a.alert_id === alertId);
        if (!alert) {
            return res.status(404).json({ success: false, message: 'Emergency not found' });
        }
        return res.json(alert);
    }

    try {
        const result = await pool.query(`SELECT * FROM emergency_alerts WHERE alert_id = $1`, [alertId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Emergency not found' });
        }
        res.json(result.rows[0]);
    } catch (error) {
        console.error('Error getting emergency details:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

/**
 * Update Emergency Status
 */
app.put('/api/v1/emergency/:alertId/status', async (req, res) => {
    const { alertId } = req.params;
    const { status } = req.body;

    if (useLocalStore) {
        const store = loadLocalStore();
        const alert = store.emergency_alerts.find(a => a.alert_id === alertId);
        if (alert) {
            alert.status = status || 'ACTIVE';
            saveLocalStore(store);
        }
        broadcastToAlert(alertId, { event: 'emergency_status_update', data: { alertId, status } });
        return res.json({ success: true, message: 'Emergency status updated' });
    }

    try {
        await pool.query(`UPDATE emergency_alerts SET status = $1 WHERE alert_id = $2`, [
            status || 'ACTIVE',
            alertId,
        ]);
        broadcastToAlert(alertId, { event: 'emergency_status_update', data: { alertId, status } });
        res.json({ success: true, message: 'Emergency status updated' });
    } catch (error) {
        console.error('Error updating emergency status:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

/**
 * Decline Emergency (Responder)
 */
app.post('/api/v1/responder/decline/:alertId', async (req, res) => {
    const { alertId } = req.params;
    res.json({ success: true, message: `Declined alert ${alertId}` });
});

// ============= Auth, User & Rating Endpoints =============

app.post('/api/v1/auth/signup', async (req, res) => {
    const { name, email, phone, phoneNumber, password } = req.body;
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPhone = (phone || phoneNumber || '').trim();
    const cleanName = (name || '').trim();

    if (!cleanName || !cleanEmail || !password) {
        return res.status(400).json({ success: false, message: 'Name, email, and password are required' });
    }

    const passwordHash = hashPassword(password);

    if (useLocalStore) {
        const store = loadLocalStore();
        store.sessions = store.sessions || {};
        const exists = store.users.find(
            u => (u.email && u.email.toLowerCase() === cleanEmail) || (cleanPhone && u.phone_number === cleanPhone)
        );
        if (exists) {
            return res.status(409).json({ success: false, message: 'Account with this email or phone already exists' });
        }
        const user = {
            user_id: crypto.randomUUID(),
            phone_number: cleanPhone || `web_${Date.now()}`,
            name: cleanName,
            email: cleanEmail,
            password_hash: passwordHash,
            profile_verified: true,
            safety_score: 85,
            verification_level: 'STANDARD',
            is_responder: false,
            created_at: new Date().toISOString(),
        };
        store.users.push(user);
        const token = crypto.randomUUID();
        store.sessions[token] = user.user_id;
        activeTokens.set(token, user);
        saveLocalStore(store);
        return res.json({
            success: true,
            token,
            user: { userId: user.user_id, name: user.name, email: user.email, phone: user.phone_number },
        });
    }

    try {
        const existing = await pool.query(
            `SELECT user_id FROM users WHERE LOWER(email) = $1 OR ($2 <> '' AND phone_number = $2)`,
            [cleanEmail, cleanPhone]
        );
        if (existing.rows.length > 0) {
            return res.status(409).json({ success: false, message: 'Account with this email or phone already exists' });
        }
        const result = await pool.query(
            `INSERT INTO users (phone_number, name, email, password_hash, profile_verified, safety_score)
             VALUES ($1, $2, $3, $4, true, 85)
             RETURNING user_id, phone_number, name, email`,
            [cleanPhone || `web_${Date.now()}`, cleanName, cleanEmail, passwordHash]
        );
        const user = result.rows[0];
        const token = crypto.randomUUID();
        activeTokens.set(token, user);
        res.json({
            success: true,
            token,
            user: { userId: user.user_id, name: user.name, email: user.email, phone: user.phone_number },
        });
    } catch (error) {
        console.error('Error signing up:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

app.post('/api/v1/auth/login', async (req, res) => {
    const { email, password } = req.body;
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!cleanEmail || !password) {
        return res.status(400).json({ success: false, message: 'Email and password are required' });
    }

    if (useLocalStore) {
        const store = loadLocalStore();
        store.sessions = store.sessions || {};
        const user = store.users.find(u => u.email && u.email.toLowerCase() === cleanEmail);
        if (!user || !verifyPassword(password, user.password_hash)) {
            return res.status(401).json({ success: false, message: 'Invalid email or password' });
        }
        const token = crypto.randomUUID();
        store.sessions[token] = user.user_id;
        activeTokens.set(token, user);
        saveLocalStore(store);
        return res.json({
            success: true,
            token,
            user: { userId: user.user_id, name: user.name, email: user.email, phone: user.phone_number },
        });
    }

    try {
        const result = await pool.query(
            `SELECT user_id, phone_number, name, email, password_hash FROM users WHERE LOWER(email) = $1`,
            [cleanEmail]
        );
        const user = result.rows[0];
        if (!user || !verifyPassword(password, user.password_hash)) {
            return res.status(401).json({ success: false, message: 'Invalid email or password' });
        }
        const token = crypto.randomUUID();
        activeTokens.set(token, user);
        res.json({
            success: true,
            token,
            user: { userId: user.user_id, name: user.name, email: user.email, phone: user.phone_number },
        });
    } catch (error) {
        console.error('Error logging in:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

app.get('/api/v1/auth/me', (req, res) => {
    const user = getAuthUser(req);
    if (!user) {
        return res.status(401).json({ success: false, message: 'Not authenticated' });
    }
    res.json({
        success: true,
        user: { userId: user.user_id, name: user.name, email: user.email, phone: user.phone_number },
    });
});

app.post('/api/v1/auth/register', async (req, res) => {
    const { phoneNumber, name, email } = req.body;

    if (useLocalStore) {
        const store = loadLocalStore();
        let user = store.users.find(u => u.phone_number === phoneNumber);
        if (!user) {
            user = {
                user_id: crypto.randomUUID(),
                phone_number: phoneNumber,
                name: name || 'User',
                email: email || null,
                profile_verified: false,
                safety_score: 85,
                verification_level: 'BASIC',
                is_responder: false,
                created_at: new Date().toISOString(),
            };
            store.users.push(user);
        } else if (name) {
            user.name = name;
        }
        saveLocalStore(store);
        return res.json({ success: true, user, otpSent: true });
    }

    try {
        const result = await pool.query(
            `INSERT INTO users (phone_number, name, email)
             VALUES ($1, $2, $3)
             ON CONFLICT (phone_number) DO UPDATE SET name = COALESCE(EXCLUDED.name, users.name)
             RETURNING user_id, phone_number, name, email`,
            [phoneNumber, name || 'User', email || null]
        );
        res.json({ success: true, user: result.rows[0], otpSent: true });
    } catch (error) {
        console.error('Error registering user:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

app.post('/api/v1/auth/verify-otp', async (req, res) => {
    const { phoneNumber, otp } = req.body;
    if (!otp) {
        return res.status(400).json({ success: false, message: 'OTP required' });
    }
    res.json({ success: true, verified: true, phoneNumber, token: 'dev-session-token' });
});

app.put('/api/v1/user/profile', async (req, res) => {
    const { userId, name, email } = req.body;
    const validId = normalizeUuid(userId);
    if (!validId || useLocalStore) {
        return res.json({ name, email });
    }
    try {
        const result = await pool.query(
            `UPDATE users SET name = COALESCE($1, name), email = COALESCE($2, email) WHERE user_id = $3 RETURNING *`,
            [name, email, validId]
        );
        res.json(result.rows[0] || { name, email });
    } catch (error) {
        console.error('Error updating profile:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

app.get('/api/v1/user/safety-score', async (req, res) => {
    res.json({ safetyScore: 85, verificationLevel: 'STANDARD' });
});

app.post('/api/v1/user/fcm-token', async (req, res) => {
    res.json({ success: true, message: 'FCM token updated' });
});

app.post('/api/v1/user/location', async (req, res) => {
    const { userId, latitude, longitude } = req.body;
    const validId = normalizeUuid(userId);
    if (useLocalStore) {
        if (validId) {
            const store = loadLocalStore();
            const user = store.users.find(u => u.user_id === validId);
            if (user) {
                user.latitude = latitude;
                user.longitude = longitude;
                saveLocalStore(store);
            }
        }
        return res.json({ success: true, message: 'Location updated' });
    }
    if (validId && latitude != null && longitude != null) {
        try {
            await pool.query(
                `UPDATE users SET location = ST_MakePoint($1, $2)::geography, last_active = NOW() WHERE user_id = $3`,
                [longitude, latitude, validId]
            );
        } catch (error) {
            console.error('Error updating location:', error);
        }
    }
    res.json({ success: true, message: 'Location updated' });
});

app.post('/api/v1/rating/responder', async (req, res) => {
    res.json({ success: true, message: 'Responder rating recorded' });
});

app.post('/api/v1/rating/victim', async (req, res) => {
    res.json({ success: true, message: 'Victim rating recorded' });
});

// ============= WebSocket Handlers =============

wss.on('connection', (ws) => {
    console.log('WebSocket client connected');

    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);

            if (data.action === 'subscribe' && data.alertId) {
                if (!clients.has(data.alertId)) {
                    clients.set(data.alertId, new Set());
                }
                clients.get(data.alertId).add(ws);
                ws.alertId = data.alertId;
                console.log(`Client subscribed to alert: ${data.alertId}`);
            }

            if (data.action === 'location_update') {
                broadcastToAlert(
                    ws.alertId,
                    {
                        event: 'responder_location_update',
                        data: { latitude: data.latitude, longitude: data.longitude },
                    },
                    ws
                );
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

function broadcastToNearby(latitude, longitude, message) {
    const messageStr = JSON.stringify(message);
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(messageStr);
        }
    });
}

// ============= Database Schema =============

const createTablesSQL = `
CREATE TABLE IF NOT EXISTS users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_number VARCHAR(15) UNIQUE NOT NULL,
    name VARCHAR(100),
    email VARCHAR(100),
    password_hash TEXT,
    profile_verified BOOLEAN DEFAULT FALSE,
    safety_score INTEGER DEFAULT 0,
    verification_level VARCHAR(20) DEFAULT 'BASIC',
    location GEOGRAPHY(POINT),
    last_active TIMESTAMP DEFAULT NOW(),
    is_responder BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT NOW()
);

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

CREATE INDEX IF NOT EXISTS idx_users_location ON users USING GIST(location);
CREATE INDEX IF NOT EXISTS idx_alerts_created ON emergency_alerts(created_at DESC);
`;

async function initializeDatabase() {
    try {
        await pool.query(createTablesSQL);
        useLocalStore = false;
        console.log('PostgreSQL database tables ready');
    } catch (error) {
        useLocalStore = true;
        console.warn('PostgreSQL unavailable (' + error.message + '). Using local JSON store at', DATA_FILE);
    }
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Mother's Hope API & Web server running on http://localhost:${PORT}`);
    initializeDatabase();
});

module.exports = app;
