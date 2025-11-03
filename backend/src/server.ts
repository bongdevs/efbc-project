import express, { Application, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import bcrypt from 'bcrypt';
import path from 'path';
import fs from 'fs';
import connectDB from './config/database';
import { DatabaseService } from './services/databaseService';

// Import routes
import eventRoutes from './routes/eventRoutes';
import registrationRoutes from './routes/registrationRoutes';
import groupRoutes from './routes/groupRoutes';
import userRoutes from './routes/userRoutes';
import authRoutes from './routes/authRoutes';

// Load environment variables
dotenv.config();

const app: Application = express();

// --- Middleware ---
app.use(cors({
  origin: process.env.FRONTEND_URL || '*',
  credentials: true
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// --- Routes ---
app.use('/api/users', userRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/registrations', registrationRoutes);
app.use('/api/groups', groupRoutes);

// --- Global Database Service ---
let databaseService: DatabaseService;

// --- Database Initialization ---
const initializeDatabase = async () => {
  try {
    const connection = await connectDB();
    databaseService = new DatabaseService(connection);
    (globalThis as any).databaseService = databaseService;

    console.log('✅ Database connected and service initialized');
    await createTables();
  } catch (error) {
    console.error('❌ Database initialization failed:', error);
    process.exit(1);
  }
};

// --- Table Creation & Migrations ---
const createTables = async () => {
  try {
    await databaseService.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        role ENUM('admin','user','guest') DEFAULT 'user',
        isActive BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    await migrateUsersEmailVerification();

    await databaseService.query(`
      CREATE TABLE IF NOT EXISTS events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        date DATE NOT NULL,
        activities JSON,
        location VARCHAR(500),
        description TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    await databaseService.query(`
      CREATE TABLE IF NOT EXISTS registrations (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT,
        event_id INT,
        first_name VARCHAR(255),
        last_name VARCHAR(255),
        email VARCHAR(255),
        total_price DECIMAL(10,2),
        payment_method VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
      )
    `);

    await databaseService.query(`
      CREATE TABLE IF NOT EXISTS \`groups\` (
        id INT AUTO_INCREMENT PRIMARY KEY,
        eventId INT NOT NULL,
        category VARCHAR(100),
        name VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (eventId) REFERENCES events(id) ON DELETE CASCADE
      )
    `);

    await migrateEventsAndRegistrationsEnhancements();

    console.log('🛠️ Database tables verified/created');
  } catch (err) {
    console.error('❌ Table creation error:', err);
  }
};

// --- Migration Helpers ---
const migrateUsersEmailVerification = async () => {
  try {
    const dbNameRows: any[] = await databaseService.query('SELECT DATABASE() as db');
    const dbName = dbNameRows[0]?.db;
    if (!dbName) return;
    const cols: any[] = await databaseService.query(
      'SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [dbName, 'users']
    );
    const has = (name: string) => cols.some(c => c.COLUMN_NAME === name);
    const alter: string[] = [];

    if (!has('email_verification_token'))
      alter.push('ADD COLUMN `email_verification_token` VARCHAR(255) NULL AFTER `isActive`');
    if (!has('email_verified_at'))
      alter.push('ADD COLUMN `email_verified_at` TIMESTAMP NULL AFTER `email_verification_token`');

    if (alter.length > 0) {
      await databaseService.query(`ALTER TABLE \`users\` ${alter.join(', ')}`);
      console.log('🧩 Users table migrated with email verification columns');
    }
  } catch (e) {
    console.warn('⚠️ Skipping user migration:', e);
  }
};

const migrateEventsAndRegistrationsEnhancements = async () => {
  try {
    const dbNameRows: any[] = await databaseService.query('SELECT DATABASE() as db');
    const dbName = dbNameRows[0]?.db;
    if (!dbName) return;
    const eventCols: any[] = await databaseService.query(
      'SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?',
      [dbName, 'events']
    );
    if (!eventCols.some(c => c.COLUMN_NAME === 'spouse_pricing')) {
      await databaseService.query('ALTER TABLE `events` ADD COLUMN `spouse_pricing` JSON NULL');
      console.log('🧩 Added spouse_pricing to events');
    }
  } catch (e) {
    console.warn('⚠️ Enhancement migration skipped:', e);
  }
};

// --- Health Check ---
app.get('/api/health', (req: Request, res: Response) => {
  res.json({
    status: 'OK',
    service: 'EFBC Conference API',
    database: databaseService ? 'Connected' : 'Disconnected',
    time: new Date().toISOString()
  });
});

// --- Demo Setup (optional) ---
app.get('/api/demo/setup', async (req: Request, res: Response) => {
  try {
    if (!databaseService)
      return res.status(500).json({ success: false, error: 'Database not initialized' });

    const adminPass = await bcrypt.hash('admin123', 10);
    await databaseService.query(
      'INSERT INTO users (name,email,password,role,isActive) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE password=VALUES(password)',
      ['Admin User', 'admin@example.com', adminPass, 'admin', true]
    );

    res.json({ success: true, message: 'Demo admin created (admin@example.com / admin123)' });
  } catch (error) {
    res.status(500).json({ success: false, error: 'Demo setup failed' });
  }
});

// --- Serve Frontend (if exists) ---
// Prefer a built frontend (build/dist/public), fall back to src if present.
const frontendCandidates = [
  path.join(__dirname, '../frontend/build'),
  path.join(__dirname, '../frontend/dist'),
  path.join(__dirname, '../frontend/public'),
  path.join(__dirname, '../frontend/src')
];
const frontendPath = frontendCandidates.find(p => fs.existsSync(p));
if (frontendPath) {
  app.use(express.static(frontendPath));
  app.get('*', (req: Request, res: Response) => {
    const indexFile = path.join(frontendPath, 'index.html');
    if (fs.existsSync(indexFile)) return res.sendFile(indexFile);
    return res.status(404).send('Frontend index not found');
  });
}

// --- Error Handling ---
app.use('*', (req: Request, res: Response) => {
  res.status(404).json({ error: 'Route not found', path: req.originalUrl });
});

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  console.error('💥', err?.message || err);
  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? (err?.message || String(err)) : undefined
  });
});

// --- Start Server ---
const startServer = async () => {
  try {
    await initializeDatabase();
    const PORT = Number(process.env.PORT) || 8080;
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`🚀 Server running on port ${PORT}`);
    });
  } catch (err) {
    console.error('❌ Failed to start:', err);
    process.exit(1);
  }
};

startServer();

export default app;
