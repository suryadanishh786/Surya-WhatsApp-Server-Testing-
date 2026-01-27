const express = require('express');
const multer = require('multer');
const pino = require('pino');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { 
    default: makeWASocket, 
    Browsers, 
    delay, 
    useMultiFileAuthState, 
    makeCacheableSignalKeyStore,
    DisconnectReason
} = require("@whiskeysockets/baileys");
const bodyParser = require('body-parser');

const app = express();
const upload = multer();

// COMPLETELY SEPARATE STORAGE FOR EACH USER
class UserSessionManager {
    constructor() {
        this.userSessions = new Map();
        this.userLogs = new Map();
    }

    // Create completely isolated user session
    createUserSession(userId, sessionData) {
        const userSession = {
            id: userId,
            sessions: new Map(),
            logs: new Map(),
            ...sessionData
        };
        this.userSessions.set(userId, userSession);
        return userSession;
    }

    // Get user session
    getUserSession(userId) {
        return this.userSessions.get(userId);
    }

    // Add session for specific user
    addSessionToUser(userId, sessionKey, sessionData) {
        if (!this.userSessions.has(userId)) {
            this.createUserSession(userId, {});
        }
        const userSession = this.userSessions.get(userId);
        userSession.sessions.set(sessionKey, {
            ...sessionData,
            userId: userId,
            startTime: new Date(),
            running: true,
            messagesSent: 0
        });
    }

    // Get session for specific user
    getUserSessionData(userId, sessionKey) {
        const userSession = this.userSessions.get(userId);
        return userSession ? userSession.sessions.get(sessionKey) : null;
    }

    // Add log for specific user
    addUserLog(userId, sessionKey, message, type = 'info') {
        if (!this.userLogs.has(userId)) {
            this.userLogs.set(userId, new Map());
        }
        const userLogs = this.userLogs.get(userId);
        if (!userLogs.has(sessionKey)) {
            userLogs.set(sessionKey, []);
        }
        
        const logEntry = {
            timestamp: new Date().toLocaleString(),
            message: message,
            type: type,
            userId: userId
        };
        
        const logs = userLogs.get(sessionKey);
        logs.push(logEntry);
        
        if (logs.length > 500) {
            userLogs.set(sessionKey, logs.slice(-500));
        }
    }

    // Get logs for specific user
    getUserLogs(userId, sessionKey) {
        if (!this.userLogs.has(userId)) {
            return [];
        }
        const userLogs = this.userLogs.get(userId);
        return userLogs.get(sessionKey) || [];
    }

    // Stop only specific user session
    stopUserSession(userId, sessionKey) {
        const userSession = this.userSessions.get(userId);
        if (userSession && userSession.sessions.has(sessionKey)) {
            const session = userSession.sessions.get(sessionKey);
            session.running = false;
            this.addUserLog(userId, sessionKey, '🛑 Session stopped by user', 'warning');
            return true;
        }
        return false;
    }

    // Get all active user sessions count
    getTotalActiveSessions() {
        let total = 0;
        for (const userSession of this.userSessions.values()) {
            for (const session of userSession.sessions.values()) {
                if (session.running) {
                    total++;
                }
            }
        }
        return total;
    }

    // Get total messages sent by all users
    getTotalMessagesSent() {
        let total = 0;
        for (const userSession of this.userSessions.values()) {
            for (const session of userSession.sessions.values()) {
                total += session.messagesSent || 0;
            }
        }
        return total;
    }

    // Get all sessions for stats
    getAllSessionsForStats() {
        const sessions = [];
        for (const [userId, userSession] of this.userSessions.entries()) {
            for (const [sessionKey, session] of userSession.sessions.entries()) {
                sessions.push({
                    key: sessionKey,
                    userId: userId,
                    startTime: session.startTime,
                    messagesSent: session.messagesSent || 0,
                    targetType: session.targetType,
                    target: session.target
                });
            }
        }
        return sessions;
    }

    // Cleanup user session directory
    cleanupUserSession(userId, sessionKey) {
        const sessionDir = path.join(__dirname, 'user_sessions', userId, sessionKey);
        try {
            if (fs.existsSync(sessionDir)) {
                fs.rmSync(sessionDir, { recursive: true, force: true });
            }
        } catch (error) {
            console.error(`Cleanup error for user ${userId} session ${sessionKey}:`, error);
        }
    }
}

// Initialize user session manager
const userManager = new UserSessionManager();

// Generate unique user ID based on request
function getUserId(req) {
    const ip = req.ip || req.connection.remoteAddress;
    const timestamp = Date.now();
    const random = crypto.randomBytes(4).toString('hex');
    return crypto.createHash('md5').update(ip + timestamp + random).digest('hex');
}

// Middleware
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

// HTML Interface - COMPLETELY ISOLATED FOR EACH USER
const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>WhatsApp Bulk Sender - Professional</title>
    <link href="https://fonts.googleapis.com/css2?family=Orbitron:wght@400;700;900&family=Rajdhani:wght@300;400;500;600;700&display=swap" rel="stylesheet">
    <link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css" rel="stylesheet">
    <link href="https://cdnjs.cloudflare.com/ajax/libs/sweetalert/1.1.3/sweetalert.min.css" rel="stylesheet">
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: 'Rajdhani', sans-serif; background: linear-gradient(135deg, #0c0c0c 0%, #1a1a2e 25%, #16213e 50%, #0f3460 75%, #0c0c0c 100%); background-attachment: fixed; min-height: 100vh; color: #ffffff; overflow-x: hidden; position: relative; }
        body::before { content: ''; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background-image: radial-gradient(circle at 20% 50%, rgba(120, 119, 198, 0.1) 0%, transparent 50%), radial-gradient(circle at 80% 20%, rgba(255, 119, 198, 0.1) 0%, transparent 50%), radial-gradient(circle at 40% 80%, rgba(120, 219, 255, 0.1) 0%, transparent 50%); z-index: -1; }
        .cyber-container { max-width: 1200px; margin: 0 auto; padding: 20px; backdrop-filter: blur(20px); background: rgba(15, 15, 30, 0.4); border: 1px solid rgba(123, 44, 191, 0.3); border-radius: 20px; box-shadow: 0 25px 50px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.1); margin-top: 20px; }
        .cyber-title { font-family: 'Orbitron', monospace; background: linear-gradient(45deg, #00ffff, #ff00ff, #ffff00, #00ffff); background-size: 400% 400%; -webkit-background-clip: text; -webkit-text-fill-color: transparent; animation: gradient-shift 3s ease-in-out infinite; text-shadow: 0 0 30px rgba(0, 255, 255, 0.5); letter-spacing: 3px; text-transform: uppercase; text-align: center; margin-bottom: 10px; }
        @keyframes gradient-shift { 0%, 100% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } }
        .mode-selector { display: flex; justify-content: center; gap: 20px; margin-bottom: 30px; }
        .mode-btn { padding: 15px 30px; border: 2px solid #00ffff; background: rgba(15, 15, 30, 0.6); color: #00ffff; font-family: 'Orbitron', monospace; font-weight: 700; text-transform: uppercase; letter-spacing: 2px; border-radius: 10px; cursor: pointer; transition: all 0.3s ease; }
        .mode-btn.active { background: linear-gradient(45deg, #7b2cbf, #00ffff); color: #ffffff; box-shadow: 0 0 20px rgba(0, 255, 255, 0.5); }
        .mode-btn:hover { transform: translateY(-2px); box-shadow: 0 5px 15px rgba(0, 255, 255, 0.3); }
        .form-section { background: rgba(15, 15, 30, 0.3); border: 1px solid rgba(123, 44, 191, 0.2); border-radius: 15px; padding: 30px; margin-bottom: 20px; backdrop-filter: blur(10px); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1); }
        .section-title { font-family: 'Orbitron', monospace; color: #00ffff; font-size: 24px; font-weight: 700; text-align: center; margin-bottom: 25px; text-transform: uppercase; letter-spacing: 2px; text-shadow: 0 0 15px rgba(0, 255, 255, 0.5); }
        .input-group { position: relative; margin-bottom: 25px; }
        .input-label { color: #00ffff; font-family: 'Orbitron', monospace; font-weight: 600; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 8px; display: block; text-shadow: 0 0 10px rgba(0, 255, 255, 0.5); }
        .cyber-input, .cyber-textarea, .cyber-select { background: rgba(15, 15, 30, 0.8); border: 2px solid rgba(123, 44, 191, 0.5); color: #00ffff; font-family: 'Rajdhani', sans-serif; font-size: 16px; font-weight: 500; padding: 15px 20px; margin-bottom: 20px; width: 100%; border-radius: 12px; backdrop-filter: blur(10px); transition: all 0.3s ease; box-shadow: inset 0 4px 10px rgba(0, 0, 0, 0.3), 0 2px 10px rgba(123, 44, 191, 0.2); }
        .cyber-input:focus, .cyber-textarea:focus, .cyber-select:focus { outline: none; border-color: #00ffff; box-shadow: inset 0 4px 15px rgba(0, 0, 0, 0.4), 0 0 20px rgba(0, 255, 255, 0.5), 0 4px 15px rgba(0, 255, 255, 0.3); transform: translateY(-2px); }
        .file-upload-wrapper { position: relative; display: inline-block; width: 100%; }
        .file-upload-input { position: absolute; opacity: 0; width: 100%; height: 100%; cursor: pointer; }
        .file-upload-label { display: flex; align-items: center; justify-content: center; padding: 20px; border: 2px dashed rgba(123, 44, 191, 0.5); border-radius: 12px; background: rgba(15, 15, 30, 0.6); color: #00ffff; font-family: 'Rajdhani', sans-serif; font-weight: 500; cursor: pointer; transition: all 0.3s ease; min-height: 80px; }
        .file-upload-label:hover { border-color: #00ffff; background: rgba(15, 15, 30, 0.8); box-shadow: 0 0 20px rgba(0, 255, 255, 0.3); }
        .file-name { color: #00ffff; margin-top: 10px; font-size: 14px; text-align: center; padding: 8px; background: rgba(0, 255, 255, 0.1); border-radius: 8px; border: 1px solid rgba(0, 255, 255, 0.3); }
        .cyber-btn { position: relative; overflow: hidden; border: 2px solid #00ffff; background: linear-gradient(45deg, rgba(123, 44, 191, 0.8), rgba(0, 255, 255, 0.2)); color: #ffffff; font-family: 'Orbitron', monospace; font-weight: 700; text-transform: uppercase; letter-spacing: 2px; padding: 15px 30px; border-radius: 15px; cursor: pointer; transition: all 0.3s ease; backdrop-filter: blur(10px); box-shadow: 0 10px 25px rgba(0, 255, 255, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.2); width: 100%; font-size: 18px; margin-top: 10px; }
        .cyber-btn:hover { transform: translateY(-3px); box-shadow: 0 15px 35px rgba(0, 255, 255, 0.4), 0 0 30px rgba(0, 255, 255, 0.6); border-color: #ff00ff; }
        .stop-btn { background: linear-gradient(45deg, rgba(220, 20, 60, 0.8), rgba(255, 69, 0, 0.2)); border-color: #ff4444; }
        .stop-btn:hover { border-color: #ff0000; box-shadow: 0 15px 35px rgba(255, 68, 68, 0.4), 0 0 30px rgba(255, 0, 0, 0.6); }
        .group-list { max-height: 500px; overflow-y: auto; margin-top: 20px; }
        .group-item { background: rgba(15, 15, 30, 0.6); border: 1px solid rgba(123, 44, 191, 0.3); border-radius: 10px; padding: 15px; margin-bottom: 10px; }
        .group-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
        .group-name { color: #00ffff; font-weight: bold; font-size: 16px; }
        .group-id { color: #ff9500; font-family: monospace; font-size: 12px; }
        .copy-btn { background: #7b2cbf; color: white; border: none; padding: 5px 10px; border-radius: 5px; cursor: pointer; font-size: 12px; }
        .copy-btn:hover { background: #00ffff; color: #000; }
        .group-details { color: #cccccc; font-size: 12px; margin-top: 5px; }
        .members-list { margin-top: 10px; max-height: 200px; overflow-y: auto; }
        .member-item { padding: 5px; border-bottom: 1px solid rgba(255,255,255,0.1); font-size: 11px; }
        .logs-container { background: rgba(0, 0, 0, 0.8); border: 1px solid #00ffff; border-radius: 10px; padding: 15px; margin-top: 20px; max-height: 400px; overflow-y: auto; font-family: monospace; font-size: 12px; }
        .log-entry { padding: 5px; border-bottom: 1px solid rgba(255,255,255,0.1); }
        .log-success { color: #00ff00; }
        .log-error { color: #ff4444; }
        .log-info { color: #00ffff; }
        .log-warning { color: #ff9500; }
        .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 20px; margin: 20px 0; }
        .stat-card { background: rgba(15, 15, 30, 0.6); border: 1px solid rgba(123, 44, 191, 0.3); border-radius: 12px; padding: 20px; text-align: center; backdrop-filter: blur(10px); }
        .stat-number { font-family: 'Orbitron', monospace; font-size: 28px; font-weight: 900; color: #00ffff; text-shadow: 0 0 15px rgba(0, 255, 255, 0.5); }
        .stat-label { color: #cccccc; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; margin-top: 5px; }
        .hidden { display: none; }
        .stop-section { background: rgba(220, 20, 60, 0.1); border: 2px solid #ff4444; border-radius: 15px; padding: 20px; margin-top: 20px; }
        .user-session-info { background: rgba(0, 255, 255, 0.1); border: 1px solid #00ffff; border-radius: 10px; padding: 15px; margin-bottom: 20px; }
    </style>
</head>
<body>
    <div class="cyber-container">
        <h1 class="cyber-title">
            <i class="fab fa-whatsapp" style="color: #25D366; margin-right: 15px;"></i>
            WhatsApp Bulk Sender Pro
        </h1>
        <p style="color: #cccccc; text-align: center; margin-bottom: 30px; font-size: 18px;">
            Professional Multi-User Broadcasting System
        </p>

        <!-- User Session Info -->
        <div id="userSessionInfo" class="user-session-info hidden">
            <h3 style="color: #00ffff; margin-bottom: 10px;">Your Personal Session</h3>
            <div id="currentUserSession"></div>
        </div>

        <!-- Stop Session Section - Always Visible -->
        <div class="stop-section">
            <h2 class="section-title" style="color: #ff4444;">
                <i class="fas fa-stop-circle" style="margin-right: 10px;"></i>
                Stop Your Session
            </h2>
            <form action="/stop" method="post">
                <div class="input-group">
                    <label class="input-label">
                        <i class="fas fa-key" style="margin-right: 8px;"></i>
                        Your Session Key to Stop
                    </label>
                    <input type="text" class="cyber-input" name="sessionKey" placeholder="Enter YOUR session key to stop messaging" required>
                </div>
                <button type="submit" class="cyber-btn stop-btn">
                    <i class="fas fa-hand-paper" style="margin-right: 10px;"></i>
                    Stop Only Your Session
                </button>
            </form>
        </div>

        <!-- Mode Selector -->
        <div class="mode-selector">
            <button class="mode-btn active" onclick="switchMode('sender')">
                <i class="fas fa-paper-plane"></i> Message Sender
            </button>
            <button class="mode-btn" onclick="switchMode('groupFinder')">
                <i class="fas fa-users"></i> Group UID Finder
            </button>
            <button class="mode-btn" onclick="switchMode('logsViewer')">
                <i class="fas fa-chart-bar"></i> View Your Details
            </button>
        </div>

        <!-- Message Sender Section -->
        <div id="senderSection" class="form-section">
            <h2 class="section-title">
                <i class="fas fa-paper-plane" style="margin-right: 10px;"></i>
                Message Sender
            </h2>

            <form action="/send" method="post" enctype="multipart/form-data" id="sendForm">
                <div class="input-group">
                    <label class="input-label">
                        <i class="fas fa-key" style="margin-right: 8px;"></i>
                        WhatsApp Credentials File
                    </label>
                    <div class="file-upload-wrapper">
                        <input type="file" class="file-upload-input" name="credsFile" accept=".json" required onchange="updateFileName(this, 'credsFileName')">
                        <label class="file-upload-label">
                            <i class="fas fa-cloud-upload-alt file-upload-icon"></i>
                            <span>Click to upload creds.json file</span>
                        </label>
                    </div>
                    <div class="file-name" id="credsFileName" style="display: none;"></div>
                </div>

                <div class="input-group">
                    <label class="input-label">
                        <i class="fas fa-file-alt" style="margin-right: 8px;"></i>
                        Messages File (.txt)
                    </label>
                    <div class="file-upload-wrapper">
                        <input type="file" class="file-upload-input" name="sms" accept=".txt" required onchange="updateFileName(this, 'smsFileName')">
                        <label class="file-upload-label">
                            <i class="fas fa-file-upload file-upload-icon"></i>
                            <span>Upload your messages text file</span>
                        </label>
                    </div>
                    <div class="file-name" id="smsFileName" style="display: none;"></div>
                </div>

                <div class="input-group">
                    <label class="input-label">
                        <i class="fas fa-user-tag" style="margin-right: 8px;"></i>
                        Sender Name
                    </label>
                    <input type="text" class="cyber-input" name="hatersName" placeholder="Enter sender name (will be prefixed to messages)" required>
                </div>

                <div class="input-group">
                    <label class="input-label">
                        <i class="fas fa-bullseye" style="margin-right: 8px;"></i>
                        Message Target Type
                    </label>
                    <select class="cyber-select" name="messageTarget" onchange="toggleTargetInput()">
                        <option value="inbox">Individual Number</option>
                        <option value="group">Group</option>
                    </select>
                </div>

                <div id="targetNumberInput" class="input-group">
                    <label class="input-label">
                        <i class="fas fa-phone" style="margin-right: 8px;"></i>
                        Target Phone Number
                    </label>
                    <input type="text" class="cyber-input" name="targetNumber" placeholder="e.g: 994402197773 (without + or country code)">
                </div>

                <div id="groupIDInput" class="input-group hidden">
                    <label class="input-label">
                        <i class="fas fa-users" style="margin-right: 8px;"></i>
                        WhatsApp Group ID
                    </label>
                    <input type="text" class="cyber-input" name="groupID" placeholder="e.g: 120363401247079101@g.us">
                </div>

                <div class="input-group">
                    <label class="input-label">
                        <i class="fas fa-clock" style="margin-right: 8px;"></i>
                        Message Interval (Seconds)
                    </label>
                    <input type="number" class="cyber-input" name="timeDelay" placeholder="Delay between messages (recommended: 5-10)" required min="1" max="3600">
                </div>

                <button type="submit" class="cyber-btn">
                    <i class="fas fa-rocket" style="margin-right: 10px;"></i>
                    Start Broadcasting
                </button>
            </form>

            <!-- Live Logs for Current Session -->
            <div id="currentLogs" class="logs-container hidden">
                <h3 style="color: #00ffff; margin-bottom: 10px;">Your Live Session Logs</h3>
                <div id="liveLogsContent"></div>
            </div>
        </div>

        <!-- Group Finder Section -->
        <div id="groupFinderSection" class="form-section hidden">
            <h2 class="section-title">
                <i class="fas fa-users" style="margin-right: 10px;"></i>
                Group UID Finder
            </h2>

            <div class="input-group">
                <label class="input-label">
                    <i class="fas fa-key" style="margin-right: 8px;"></i>
                    WhatsApp Credentials File
                </label>
                <div class="file-upload-wrapper">
                    <input type="file" class="file-upload-input" id="groupFinderCreds" accept=".json" onchange="updateFileName(this, 'groupFinderFileName')">
                    <label class="file-upload-label">
                        <i class="fas fa-cloud-upload-alt file-upload-icon"></i>
                        <span>Click to upload creds.json file</span>
                    </label>
                </div>
                <div class="file-name" id="groupFinderFileName" style="display: none;"></div>
            </div>

            <button class="cyber-btn" onclick="findGroups()">
                <i class="fas fa-search" style="margin-right: 10px;"></i>
                Find Groups
            </button>

            <div id="groupsList" class="group-list hidden">
                <h3 style="color: #00ffff; margin-bottom: 15px;">Your WhatsApp Groups</h3>
            </div>
        </div>

        <!-- Logs Viewer Section -->
        <div id="logsViewerSection" class="form-section hidden">
            <h2 class="section-title">
                <i class="fas fa-chart-bar" style="margin-right: 10px;"></i>
                View Your Details
            </h2>

            <div class="input-group">
                <label class="input-label">
                    <i class="fas fa-key" style="margin-right: 8px;"></i>
                    Your Session Key
                </label>
                <input type="text" class="cyber-input" id="sessionKeyInput" placeholder="Enter YOUR session key to view logs">
            </div>

            <button class="cyber-btn" onclick="viewSessionLogs()">
                <i class="fas fa-eye" style="margin-right: 10px;"></i>
                View Your Details
            </button>

            <div id="sessionLogs" class="logs-container hidden">
                <h3 style="color: #00ffff; margin-bottom: 10px;">Your Session Details & Logs</h3>
                <div id="sessionLogsContent"></div>
            </div>
        </div>

        <!-- Global Stats -->
        <div class="form-section">
            <h2 class="section-title">
                <i class="fas fa-chart-line" style="margin-right: 10px;"></i>
                System Statistics
            </h2>
            <div class="stats-grid">
                <div class="stat-card">
                    <div class="stat-number" id="activeSessions">0</div>
                    <div class="stat-label">Active Sessions</div>
                </div>
                <div class="stat-card">
                    <div class="stat-number" id="totalMessages">0</div>
                    <div class="stat-label">Messages Sent</div>
                </div>
                <div class="stat-card">
                    <div class="stat-number" id="uptime">00:00:00</div>
                    <div class="stat-label">Server Uptime</div>
                </div>
            </div>
        </div>
    </div>

    <script src="https://code.jquery.com/jquery-3.6.0.min.js"></script>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/sweetalert/1.1.3/sweetalert.min.js"></script>
    <script>
        let currentSessionKey = '';
        let logInterval = null;

        function switchMode(mode) {
            document.getElementById('senderSection').classList.add('hidden');
            document.getElementById('groupFinderSection').classList.add('hidden');
            document.getElementById('logsViewerSection').classList.add('hidden');
            
            document.querySelectorAll('.mode-btn').forEach(btn => {
                btn.classList.remove('active');
            });
            
            document.getElementById(mode + 'Section').classList.remove('hidden');
            event.target.classList.add('active');
            
            if (mode !== 'sender' && logInterval) {
                clearInterval(logInterval);
                logInterval = null;
            }
        }

        function toggleTargetInput() {
            const targetType = document.querySelector('select[name="messageTarget"]').value;
            const targetNumberInput = document.getElementById('targetNumberInput');
            const groupIDInput = document.getElementById('groupIDInput');

            if (targetType === 'inbox') {
                targetNumberInput.classList.remove('hidden');
                groupIDInput.classList.add('hidden');
            } else {
                targetNumberInput.classList.add('hidden');
                groupIDInput.classList.remove('hidden');
            }
        }

        function updateFileName(input, elementId) {
            const fileNameElement = document.getElementById(elementId);
            if (input.files[0]) {
                fileNameElement.innerHTML = '<i class="fas fa-check-circle" style="color: #00ff00; margin-right: 8px;"></i><strong>' + input.files[0].name + '</strong><span style="color: #888; margin-left: 10px;">(' + (input.files[0].size / 1024).toFixed(2) + ' KB)</span>';
                fileNameElement.style.display = 'block';
            } else {
                fileNameElement.style.display = 'none';
            }
        }

        async function findGroups() {
            const fileInput = document.getElementById('groupFinderCreds');
            if (!fileInput.files[0]) {
                swal('Error', 'Please upload a creds.json file', 'error');
                return;
            }

            const formData = new FormData();
            formData.append('credsFile', fileInput.files[0]);

            try {
                const response = await fetch('/find-groups', {
                    method: 'POST',
                    body: formData
                });
                
                const result = await response.json();
                
                if (result.success) {
                    displayGroups(result.groups);
                } else {
                    swal('Error', result.error || 'Failed to fetch groups', 'error');
                }
            } catch (error) {
                swal('Error', 'Failed to fetch groups: ' + error.message, 'error');
            }
        }

        function displayGroups(groups) {
            const groupsList = document.getElementById('groupsList');
            groupsList.classList.remove('hidden');
            groupsList.innerHTML = '<h3 style="color: #00ffff; margin-bottom: 15px;">Your WhatsApp Groups</h3>';
            
            groups.forEach(group => {
                const groupElement = document.createElement('div');
                groupElement.className = 'group-item';
                groupElement.innerHTML = '<div class="group-header"><div><div class="group-name">' + (group.name || 'Unknown Group') + '</div><div class="group-id">' + group.id + '</div></div><button class="copy-btn" onclick="copyToClipboard(\\'' + group.id + '\\')"><i class="fas fa-copy"></i> Copy UID</button></div><div class="group-details"><div>Created: ' + (group.creation || 'Unknown') + '</div><div>Members: ' + (group.size || 0) + ' participants</div></div><div class="members-list">' + (group.participants ? group.participants.map(p => '<div class="member-item">' + (p.name || 'Unknown') + ' - ' + p.id + '</div>').join('') : '<div>No member details available</div>') + '</div>';
                groupsList.appendChild(groupElement);
            });
        }

        function copyToClipboard(text) {
            navigator.clipboard.writeText(text).then(() => {
                swal('Success', 'Group UID copied to clipboard!', 'success');
            }).catch(() => {
                const textArea = document.createElement('textarea');
                textArea.value = text;
                document.body.appendChild(textArea);
                textArea.select();
                document.execCommand('copy');
                document.body.removeChild(textArea);
                swal('Success', 'Group UID copied to clipboard!', 'success');
            });
        }

        async function viewSessionLogs() {
            const sessionKey = document.getElementById('sessionKeyInput').value.trim();
            if (!sessionKey) {
                swal('Error', 'Please enter your session key', 'error');
                return;
            }

            try {
                const response = await fetch('/session-logs?key=' + sessionKey);
                const result = await response.json();
                
                if (result.success) {
                    displaySessionLogs(result);
                } else {
                    swal('Error', result.error || 'Your session not found', 'error');
                }
            } catch (error) {
                swal('Error', 'Failed to fetch your session logs', 'error');
            }
        }

        function displaySessionLogs(sessionData) {
            const logsContainer = document.getElementById('sessionLogs');
            const logsContent = document.getElementById('sessionLogsContent');
            
            logsContainer.classList.remove('hidden');
            
            let html = '<div class="log-entry log-info"><strong>Your Session Key:</strong> ' + sessionData.session.key + '<br><strong>Started:</strong> ' + new Date(sessionData.session.startTime).toLocaleString() + '<br><strong>Your Messages Sent:</strong> ' + (sessionData.session.messagesSent || 0) + '<br><strong>Your Target:</strong> ' + sessionData.session.targetType + ' - ' + sessionData.session.target + '<br><strong>Your Uptime:</strong> ' + (sessionData.session.uptime || 'Unknown') + '</div><div style="margin: 15px 0; border-top: 1px solid #00ffff;"></div><h4 style="color: #00ffff;">Your Session Logs:</h4>';
            
            if (sessionData.logs && sessionData.logs.length > 0) {
                sessionData.logs.forEach(log => {
                    const logClass = log.type === 'error' ? 'log-error' : log.type === 'success' ? 'log-success' : log.type === 'warning' ? 'log-warning' : 'log-info';
                    html += '<div class="log-entry ' + logClass + '">[' + log.timestamp + '] ' + log.message + '</div>';
                });
            } else {
                html += '<div class="log-entry log-warning">No logs available for your session</div>';
            }
            
            logsContent.innerHTML = html;
            logsContainer.scrollTop = logsContainer.scrollHeight;
        }

        document.getElementById('sendForm').addEventListener('submit', function(e) {
            e.preventDefault();
            
            const timeDelay = parseInt(document.querySelector('input[name="timeDelay"]').value);
            if (timeDelay < 5) {
                swal({ title: "Warning!", text: "Time delay less than 5 seconds may cause WhatsApp to block your number. Continue anyway?", type: "warning", showCancelButton: true, confirmButtonColor: "#ff9500", confirmButtonText: "Yes, continue!", cancelButtonText: "No, let me change it" }, function(isConfirm) {
                    if (isConfirm) { submitSendForm(); }
                });
            } else { submitSendForm(); }

            function submitSendForm() {
                swal({ title: "Start Broadcasting?", text: "This will begin sending messages to the specified target. Make sure all information is correct.", type: "info", showCancelButton: true, confirmButtonColor: "#7b2cbf", confirmButtonText: "Start Broadcasting!", cancelButtonText: "Cancel", closeOnConfirm: false }, function(isConfirm) {
                    if (isConfirm) {
                        const formData = new FormData(e.target);
                        fetch('/send', { method: 'POST', body: formData })
                        .then(response => response.text())
                        .then(html => {
                            const tempDiv = document.createElement('div');
                            tempDiv.innerHTML = html;
                            const sessionKeyElement = tempDiv.querySelector('div[style*="font-size: 32px"]');
                            if (sessionKeyElement) {
                                currentSessionKey = sessionKeyElement.textContent.trim();
                                document.getElementById('userSessionInfo').classList.remove('hidden');
                                document.getElementById('currentUserSession').innerHTML = '<strong>Your Session Key:</strong> ' + currentSessionKey + '<br><strong>Status:</strong> <span style="color: #00ff00;">Running</span>';
                                document.getElementById('currentLogs').classList.remove('hidden');
                                startLiveLogs();
                            }
                            document.body.innerHTML = html;
                        })
                        .catch(error => { swal('Error', 'Failed to start session: ' + error.message, 'error'); });
                    }
                });
            }
        });

        function startLiveLogs() {
            if (logInterval) clearInterval(logInterval);
            logInterval = setInterval(async () => {
                if (!currentSessionKey) return;
                try {
                    const response = await fetch('/session-logs?key=' + currentSessionKey);
                    const result = await response.json();
                    if (result.success) { updateLiveLogs(result); }
                } catch (error) { console.error('Failed to fetch live logs:', error); }
            }, 2000);
        }

        function updateLiveLogs(sessionData) {
            const logsContent = document.getElementById('liveLogsContent');
            let html = '';
            if (sessionData.logs && sessionData.logs.length > 0) {
                sessionData.logs.slice(-20).forEach(log => {
                    const logClass = log.type === 'error' ? 'log-error' : log.type === 'success' ? 'log-success' : log.type === 'warning' ? 'log-warning' : 'log-info';
                    html += '<div class="log-entry ' + logClass + '">[' + log.timestamp + '] ' + log.message + '</div>';
                });
            } else { html = '<div class="log-entry log-info">Waiting for your logs...</div>'; }
            logsContent.innerHTML = html;
            logsContent.scrollTop = logsContent.scrollHeight;
        }

        document.addEventListener('DOMContentLoaded', function() {
            toggleTargetInput();
            updateStats();
            setInterval(updateStats, 5000);
            let startTime = Date.now();
            setInterval(() => {
                const uptime = Date.now() - startTime;
                const hours = Math.floor(uptime / (1000 * 60 * 60));
                const minutes = Math.floor((uptime % (1000 * 60 * 60)) / (1000 * 60));
                const seconds = Math.floor((uptime % (1000 * 60)) / 1000);
                document.getElementById('uptime').textContent = hours.toString().padStart(2, '0') + ':' + minutes.toString().padStart(2, '0') + ':' + seconds.toString().padStart(2, '0');
            }, 1000);
        });

        function updateStats() {
            fetch('/stats').then(response => response.json()).then(data => {
                document.getElementById('activeSessions').textContent = data.activeSessions;
                document.getElementById('totalMessages').textContent = data.totalMessages;
            }).catch(console.error);
        }
    </script>
</body>
</html>`;

// Serve HTML
app.get('/', (req, res) => {
    res.send(HTML);
});

// Group Finder Endpoint - COMPLETELY ISOLATED
app.post('/find-groups', upload.single('credsFile'), async (req, res) => {
    const userId = getUserId(req);
    
    try {
        if (!req.file) {
            return res.json({ success: false, error: 'No file uploaded' });
        }

        const userTempDir = path.join(__dirname, 'user_temp', userId, crypto.randomBytes(8).toString('hex'));
        fs.mkdirSync(userTempDir, { recursive: true });

        fs.writeFileSync(path.join(userTempDir, 'creds.json'), req.file.buffer.toString());

        const { state, saveCreds } = await useMultiFileAuthState(userTempDir);
        
        const sock = makeWASocket({
            logger: pino({ level: 'silent' }),
            printQRInTerminal: false,
            browser: Browsers.ubuntu('Chrome'),
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
            },
            markOnlineOnConnect: false,
            syncFullHistory: false,
        });

        let connectionResolved = false;
        const groups = await new Promise((resolve) => {
            const timeout = setTimeout(() => {
                if (!connectionResolved) {
                    connectionResolved = true;
                    sock.end();
                    fs.rmSync(userTempDir, { recursive: true, force: true });
                    resolve([]);
                }
            }, 30000);

            sock.ev.on('connection.update', async (update) => {
                const { connection } = update;

                if (connection === 'open' && !connectionResolved) {
                    connectionResolved = true;
                    clearTimeout(timeout);
                    
                    try {
                        const groupData = [];
                        const groups = await sock.groupFetchAllParticipating();
                        
                        for (const [jid, group] of Object.entries(groups)) {
                            const participants = group.participants?.map(p => ({
                                id: p.id,
                                name: 'User'
                            })) || [];
                            
                            groupData.push({
                                id: jid,
                                name: group.subject || 'Unknown Group',
                                size: group.participants?.length || 0,
                                creation: group.creation ? new Date(group.creation * 1000).toLocaleDateString() : 'Unknown',
                                participants: participants.slice(0, 20)
                            });
                        }
                        
                        resolve(groupData);
                    } catch (error) {
                        console.error('Group fetch error for user', userId, ':', error);
                        resolve([]);
                    } finally {
                        sock.end();
                        fs.rmSync(userTempDir, { recursive: true, force: true });
                    }
                } else if (connection === 'close' && !connectionResolved) {
                    connectionResolved = true;
                    clearTimeout(timeout);
                    resolve([]);
                }
            });
        });

        res.json({ success: true, groups });

    } catch (error) {
        console.error('Group finder error for user', userId, ':', error);
        res.json({ success: false, error: error.message });
    }
});

// Session Logs Endpoint - USER SPECIFIC
app.get('/session-logs', (req, res) => {
    const sessionKey = req.query.key;
    const userId = getUserId(req);
    
    if (!sessionKey) {
        return res.json({ success: false, error: 'Session key required' });
    }

    const userSession = userManager.getUserSessionData(userId, sessionKey);
    if (!userSession) {
        return res.json({ success: false, error: 'Your session not found' });
    }

    const logs = userManager.getUserLogs(userId, sessionKey);
    
    const uptime = userSession ? Date.now() - new Date(userSession.startTime).getTime() : 0;
    const uptimeStr = formatUptime(uptime);

    res.json({
        success: true,
        session: {
            key: sessionKey,
            startTime: userSession.startTime,
            messagesSent: userSession.messagesSent || 0,
            targetType: userSession.targetType,
            target: userSession.target,
            uptime: uptimeStr,
            userId: userId
        },
        logs: logs.slice(-100)
    });
});

// Helper function to format uptime
function formatUptime(ms) {
    const seconds = Math.floor(ms / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

// MAIN SEND HANDLER - COMPLETELY ISOLATED PER USER
app.post('/send', upload.fields([{ name: 'sms' }, { name: 'credsFile' }]), async (req, res) => {
    const userId = getUserId(req);
    const credsFile = req.files['credsFile']?.[0];
    const smsFile = req.files['sms']?.[0];
    const targetNumber = req.body.targetNumber;
    const groupID = req.body.groupID;
    const timeDelay = parseInt(req.body.timeDelay, 10) * 1000;
    const hatersName = req.body.hatersName;
    const messageTarget = req.body.messageTarget;

    if (!credsFile) {
        return res.status(400).send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #ff4444; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #ff4444; font-size: 32px; margin-bottom: 20px;">❌ Error</h1><p style="font-size: 18px; margin-bottom: 30px;">Please upload a valid creds.json file.</p><a href="/" style="color: #00ffff; text-decoration: none; font-size: 16px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block;">← Go Back</a></div>');
    }

    if (!smsFile) {
        return res.status(400).send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #ff4444; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #ff4444; font-size: 32px; margin-bottom: 20px;">❌ Error</h1><p style="font-size: 18px; margin-bottom: 30px;">Please upload a valid messages file (.txt).</p><a href="/" style="color: #00ffff; text-decoration: none; font-size: 16px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block;">← Go Back</a></div>');
    }

    const sessionKey = crypto.randomBytes(12).toString('hex');
    const userSessionDir = path.join(__dirname, 'user_sessions', userId, sessionKey);

    try {
        fs.mkdirSync(userSessionDir, { recursive: true });

        try {
            const credsContent = credsFile.buffer.toString();
            JSON.parse(credsContent);
            fs.writeFileSync(path.join(userSessionDir, 'creds.json'), credsContent);
        } catch (jsonError) {
            return res.status(400).send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #ff4444; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #ff4444; font-size: 32px; margin-bottom: 20px;">❌ Invalid JSON</h1><p style="font-size: 18px; margin-bottom: 30px;">The uploaded creds.json file is not valid JSON format.</p><a href="/" style="color: #00ffff; text-decoration: none; font-size: 16px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block;">← Go Back</a></div>');
        }

        const smsContent = smsFile.buffer.toString('utf8')
            .split('\n')
            .map(line => line.trim())
            .filter(Boolean);

        if (smsContent.length === 0) {
            return res.status(400).send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #ff4444; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #ff4444; font-size: 32px; margin-bottom: 20px;">❌ Empty Messages</h1><p style="font-size: 18px; margin-bottom: 30px;">The messages file is empty or contains no valid messages.</p><a href="/" style="color: #00ffff; text-decoration: none; font-size: 16px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block;">← Go Back</a></div>');
        }

        // Store user session data COMPLETELY SEPARATELY
        userManager.addSessionToUser(userId, sessionKey, {
            targetType: messageTarget,
            target: messageTarget === 'inbox' ? targetNumber : groupID,
            messages: smsContent,
            currentIndex: 0,
            credsFileName: credsFile.originalname
        });

        // Add user-specific logs
        userManager.addUserLog(userId, sessionKey, '🚀 Your session started with ' + smsContent.length + ' messages', 'info');
        userManager.addUserLog(userId, sessionKey, '📁 Using your credentials file: ' + credsFile.originalname, 'info');
        userManager.addUserLog(userId, sessionKey, '🎯 Your Target: ' + (messageTarget === 'inbox' ? 'Phone: ' + targetNumber : 'Group: ' + groupID), 'info');
        userManager.addUserLog(userId, sessionKey, '⏰ Your Delay: ' + req.body.timeDelay + ' seconds between messages', 'info');

        // Start messaging process for this user only
        sendUserSms(userId, sessionKey, userSessionDir, smsContent, targetNumber, groupID, timeDelay, hatersName, messageTarget);

        res.send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #00ffff; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #00ffff; font-size: 48px; margin-bottom: 20px;">🚀 Your Session Started!</h1><div style="background: rgba(15,15,30,0.8); border: 2px solid #7b2cbf; border-radius: 15px; padding: 30px; margin: 30px auto; max-width: 600px;"><h2 style="color: #7b2cbf; margin-bottom: 20px;">Your Session Details</h2><p style="font-size: 24px; margin-bottom: 15px;"><strong>Your Session Key:</strong></p><div style="background: rgba(0,255,255,0.1); border: 1px solid #00ffff; border-radius: 10px; padding: 15px; font-size: 32px; font-weight: bold; letter-spacing: 2px; margin-bottom: 20px;">' + sessionKey + '</div><p style="font-size: 16px; color: #cccccc; margin-bottom: 15px;">Your Target: ' + (messageTarget === 'inbox' ? 'Phone Number' : 'Group') + '</p><p style="font-size: 16px; color: #cccccc; margin-bottom: 15px;">Your Messages: ' + smsContent.length + ' loaded</p><p style="font-size: 16px; color: #cccccc; margin-bottom: 25px;">Your Interval: ' + req.body.timeDelay + ' seconds</p><p style="color: #ff9500; font-size: 14px; margin-bottom: 20px;">⚠️ Save YOUR session key to view YOUR logs and stop YOUR messaging later!</p></div><a href="/" style="color: #00ffff; text-decoration: none; font-size: 18px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block; margin-top: 20px;">← Back to Dashboard</a></div>');

    } catch (error) {
        console.error('Upload error for user', userId, ':', error);
        res.status(500).send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #ff4444; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #ff4444; font-size: 32px; margin-bottom: 20px;">💥 Server Error</h1><p style="font-size: 18px; margin-bottom: 30px;">An error occurred while processing your request. Please try again.</p><a href="/" style="color: #00ffff; text-decoration: none; font-size: 16px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block;">← Go Back</a></div>');
    }
});

// STOP SESSION ENDPOINT - USER SPECIFIC
app.post('/stop', (req, res) => {
    const sessionKey = req.body.sessionKey;
    const userId = getUserId(req);

    if (userManager.stopUserSession(userId, sessionKey)) {
        userManager.cleanupUserSession(userId, sessionKey);
        
        res.send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #00ffff; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #ff4444; font-size: 48px; margin-bottom: 20px;">🛑 Your Session Stopped!</h1><div style="background: rgba(15,15,30,0.8); border: 2px solid #ff4444; border-radius: 15px; padding: 30px; margin: 30px auto; max-width: 600px;"><h2 style="color: #ff4444; margin-bottom: 20px;">Your Session Terminated</h2><p style="font-size: 18px; margin-bottom: 15px;">Your Session Key: <strong>' + sessionKey + '</strong></p><p style="font-size: 16px; color: #cccccc; margin-bottom: 15px;">Status: Successfully stopped</p><p style="font-size: 16px; color: #cccccc;">Only YOUR session has been stopped. Other users sessions are still running.</p></div><a href="/" style="color: #00ffff; text-decoration: none; font-size: 18px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block; margin-top: 20px;">← Back to Dashboard</a></div>');
    } else {
        res.status(404).send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #ff4444; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #ff4444; font-size: 32px; margin-bottom: 20px;">❌ Session Not Found</h1><p style="font-size: 18px; margin-bottom: 30px;">Your session key not found or already stopped.</p><a href="/" style="color: #00ffff; text-decoration: none; font-size: 16px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block;">← Go Back</a></div>');
    }
});

// API endpoint to get session stats
app.get('/stats', (req, res) => {
    const stats = {
        activeSessions: userManager.getTotalActiveSessions(),
        totalMessages: userManager.getTotalMessagesSent(),
        sessions: userManager.getAllSessionsForStats()
    };
    res.json(stats);
});

// MESSAGE SENDER FUNCTION - COMPLETELY ISOLATED PER USER
async function sendUserSms(userId, sessionKey, userSessionDir, smsContentArray, targetNumber, groupID, timeDelay, hatersName, messageTarget) {
    try {
        const { state, saveCreds } = await useMultiFileAuthState(userSessionDir);
        
        const sock = makeWASocket({
            logger: pino({ level: 'silent' }),
            printQRInTerminal: false,
            browser: Browsers.ubuntu('Chrome'),
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
            },
            markOnlineOnConnect: false,
            syncFullHistory: false,
            connectTimeoutMs: 60000,
        });

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect } = update;

            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

                userManager.addUserLog(userId, sessionKey, '🔌 Your connection closed. Status: ' + statusCode + ', Reconnect: ' + shouldReconnect, 'warning');

                if (shouldReconnect) {
                    const userSession = userManager.getUserSessionData(userId, sessionKey);
                    if (userSession && userSession.running) {
                        userManager.addUserLog(userId, sessionKey, '🔄 Attempting to reconnect your session in 5 seconds...', 'info');
                        await delay(5000);
                        sendUserSms(userId, sessionKey, userSessionDir, smsContentArray, targetNumber, groupID, timeDelay, hatersName, messageTarget);
                    }
                } else {
                    userManager.addUserLog(userId, sessionKey, '🏁 Your session terminated due to connection issues', 'error');
                    const userSession = userManager.getUserSessionData(userId, sessionKey);
                    if (userSession) {
                        userSession.running = false;
                    }
                }
            } else if (connection === 'open') {
                userManager.addUserLog(userId, sessionKey, '✅ Your WhatsApp connected successfully', 'success');
                console.log('User [' + userId + '] Session [' + sessionKey + '] ✅ WhatsApp connected successfully');

                userMessagingLoop(sock, userId, sessionKey, smsContentArray, targetNumber, groupID, timeDelay, hatersName, messageTarget);
            }
        });

        sock.ev.on('creds.update', saveCreds);

    } catch (error) {
        userManager.addUserLog(userId, sessionKey, '💥 Your WhatsApp connection error: ' + error.message, 'error');
        console.error('User [' + userId + '] Session [' + sessionKey + '] 💥 WhatsApp connection error:', error);

        const userSession = userManager.getUserSessionData(userId, sessionKey);
        if (userSession) {
            userSession.running = false;
        }
    }
}

// USER MESSAGING LOOP FUNCTION - COMPLETELY ISOLATED
async function userMessagingLoop(sock, userId, sessionKey, smsContentArray, targetNumber, groupID, timeDelay, hatersName, messageTarget) {
    while (true) {
        const userSession = userManager.getUserSessionData(userId, sessionKey);
        if (!userSession || !userSession.running) {
            userManager.addUserLog(userId, sessionKey, '🏁 Your messaging session ended', 'info');
            console.log('User [' + userId + '] Session [' + sessionKey + '] 🏁 Messaging session ended');
            break;
        }

        let currentIndex = userSession.currentIndex || 0;
        
        if (currentIndex >= smsContentArray.length) {
            currentIndex = 0;
            userSession.currentIndex = 0;
            userManager.addUserLog(userId, sessionKey, '🔄 Restarting your message loop from beginning', 'info');
        }

        const sms = smsContentArray[currentIndex];
        const msg = hatersName ? hatersName + ': ' + sms : sms;

        try {
            if (!sock.user) {
                userManager.addUserLog(userId, sessionKey, '❌ No active connection for your session, waiting...', 'warning');
                await delay(5000);
                continue;
            }

            let sendResult;
            if (messageTarget === 'inbox') {
                const jid = targetNumber.replace(/[^0-9]/g, '') + '@s.whatsapp.net';
                userManager.addUserLog(userId, sessionKey, '📤 Sending your message ' + (currentIndex + 1) + '/' + smsContentArray.length + ' to ' + targetNumber, 'info');
                sendResult = await sock.sendMessage(jid, { text: msg });
            } else {
                const jid = groupID.includes('@g.us') ? groupID : groupID + '@g.us';
                userManager.addUserLog(userId, sessionKey, '📤 Sending your message ' + (currentIndex + 1) + '/' + smsContentArray.length + ' to group ' + jid, 'info');
                sendResult = await sock.sendMessage(jid, { text: msg });
            }

            if (sendResult) {
                userSession.messagesSent = (userSession.messagesSent || 0) + 1;
                userSession.currentIndex = currentIndex + 1;

                const logMsg = '✅ Your message ' + (currentIndex + 1) + '/' + smsContentArray.length + ' sent successfully: ' + msg.substring(0, 50) + (msg.length > 50 ? '...' : '');
                userManager.addUserLog(userId, sessionKey, logMsg, 'success');
                console.log('User [' + userId + '] ' + logMsg);
                
                await delay(timeDelay);
            }

        } catch (sendError) {
            const errorMsg = '❌ Your message ' + (currentIndex + 1) + ' send failed: ' + sendError.message;
            userManager.addUserLog(userId, sessionKey, errorMsg, 'error');
            console.error('User [' + userId + '] ' + errorMsg);

            if (sendError.message.includes('rate') || sendError.message.includes('429') || sendError.message.includes('too many')) {
                userManager.addUserLog(userId, sessionKey, '⏳ Your session rate limited, waiting 60 seconds...', 'warning');
                await delay(60000);
            } else if (sendError.message.includes('not-authorized') || sendError.message.includes('401') || sendError.message.includes('logout')) {
                userManager.addUserLog(userId, sessionKey, '🔐 Your authentication failed, stopping your session', 'error');
                userSession.running = false;
                break;
            } else if (sendError.message.includes('group') || sendError.message.includes('participant')) {
                userManager.addUserLog(userId, sessionKey, '👥 Your group error, skipping message', 'warning');
                userSession.currentIndex = currentIndex + 1;
                await delay(5000);
            } else {
                userManager.addUserLog(userId, sessionKey, '⏸️ Your session waiting 15 seconds before retry...', 'warning');
                await delay(15000);
            }
        }
    }
}

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({
        status: 'OK',
        timestamp: new Date().toISOString(),
        activeSessions: userManager.getTotalActiveSessions(),
        totalUsers: userManager.userSessions.size,
        uptime: process.uptime()
    });
});

// 404 handler
app.use((req, res) => {
    res.status(404).send('<div style="font-family: Arial, sans-serif; background: #0c0c0c; color: #ff4444; padding: 40px; text-align: center; min-height: 100vh;"><h1 style="color: #ff4444; font-size: 48px; margin-bottom: 20px;">404</h1><p style="font-size: 18px; margin-bottom: 30px;">Page not found</p><a href="/" style="color: #00ffff; text-decoration: none; font-size: 16px; border: 2px solid #00ffff; padding: 15px 30px; border-radius: 10px; display: inline-block;">← Go Home</a></div>');
});

const PORT = process.env.PORT || 20320;

// Suppress noisy Baileys logs
const originalWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, encoding, callback) => {
    const str = chunk.toString();
    if (str.includes("Closing stale open session") || str.includes("Closing session: SessionEntry") || str.includes("Sessions are being opened") || str.includes("DB:INFO") || str.includes("connection-status") || str.includes("QR") || str.includes("qrcode")) {
        return;
    }
    return originalWrite(chunk, encoding, callback);
};

// Graceful shutdown handler
process.on('SIGINT', () => {
    console.log('\n🛑 Shutting down gracefully...');
    
    // Stop all user sessions
    for (const [userId, userSession] of userManager.userSessions.entries()) {
        for (const [sessionKey, session] of userSession.sessions.entries()) {
            if (session.running) {
                console.log('Stopping user [' + userId + '] session [' + sessionKey + ']');
                session.running = false;
                userManager.cleanupUserSession(userId, sessionKey);
            }
        }
    }
    
    console.log('✅ All user sessions stopped and cleaned up');
    process.exit(0);
});

// Error handling
process.on('uncaughtException', (err) => {
    console.error('💥 Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('💥 Unhandled Rejection at:', promise, 'reason:', reason);
});

// Start server
app.listen(PORT, () => {
    console.log('═══════════════════════════════════════════════');
    console.log('🚀 WhatsApp Bulk Sender Pro Server Started');
    console.log('═══════════════════════════════════════════════');
    console.log('📱 Server running at: http://localhost:' + PORT);
    console.log('👥 Multi-User System: COMPLETELY ISOLATED');
    console.log('💾 User Sessions: ' + path.join(__dirname, 'user_sessions'));
    console.log('═══════════════════════════════════════════════');
    console.log('⚡ Features: Multi-User, Isolated Sessions');
    console.log('🛑 Stop Button: User-specific session control');
    console.log('🔒 Data Privacy: Each user sees only their data');
    console.log('📊 Professional multi-user broadcasting system ready!');
    console.log('═══════════════════════════════════════════════');
});
