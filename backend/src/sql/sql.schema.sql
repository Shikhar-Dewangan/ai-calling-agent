
CREATE DATABASE IF NOT EXISTS ai_calling_agent
    CHARACTER SET utf8mb4
    COLLATE utf8mb4_unicode_ci;

USE ai_calling_agent;


-- 1. STUDENT LEADS
CREATE TABLE leads (
    -- Internal auto-increment key. The calling API uses lead_id below.
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,

    -- External/business identifier passed in /api/v1/calls/leads/:leadId.
    lead_id VARCHAR(100) NOT NULL UNIQUE,

    name VARCHAR(150),
    mobile VARCHAR(30) NOT NULL,

    course VARCHAR(150) DEFAULT NULL,

    source VARCHAR(100),
    status VARCHAR(50) DEFAULT 'new',

    last_call_sid VARCHAR(150),
    last_call_status VARCHAR(50),
    last_called_at DATETIME,

    followup_date DATETIME,
    callback_schedule_at DATETIME,

    remarks TEXT,
    panel_payload JSON,

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    INDEX idx_lead_mobile (mobile),
    INDEX idx_lead_status (status),
    INDEX idx_lead_callback (callback_schedule_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- 2. COURSE INFORMATION
CREATE TABLE courses (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,

    course_name VARCHAR(150) NOT NULL UNIQUE,

    description TEXT,
    eligibility TEXT,

    duration VARCHAR(100),
    degree_type VARCHAR(100),

    course_details JSON,

    is_active BOOLEAN DEFAULT TRUE,

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- 3. COURSE FEES
CREATE TABLE course_fees (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,

    course_id BIGINT UNSIGNED NOT NULL,

    academic_year VARCHAR(20),

    tuition_fee DECIMAL(12,2),
    admission_fee DECIMAL(12,2),
    other_fees DECIMAL(12,2),

    scholarship_details TEXT,

    additional_information JSON,

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    INDEX idx_fee_course (course_id),

    CONSTRAINT fk_fee_course
        FOREIGN KEY (course_id)
        REFERENCES courses(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- 4. CALL LOGS
CREATE TABLE ai_call_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,

    call_sid VARCHAR(150),
    stream_sid VARCHAR(150),

    lead_id VARCHAR(100),
    mobile VARCHAR(30),

    direction ENUM('inbound', 'outbound')
        DEFAULT 'outbound',

    status VARCHAR(50),
    call_state VARCHAR(50),

    duration INT DEFAULT 0,
    talk_time INT DEFAULT 0,

    recording_url TEXT,

    lead_outcome ENUM(
        'interested',
        'not_interested',
        'callback_requested',
        'uncertain',
        'conversation_incomplete'
    ),

    detected_language VARCHAR(50),

    transcript_status VARCHAR(50)
        DEFAULT 'pending',

    recording_transcript_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,

    transcript_text LONGTEXT,
    summary TEXT,
    remarks TEXT,

    course VARCHAR(150),

    followup_date DATETIME,
    callback_schedule_at DATETIME,

    counsellor_requested BOOLEAN DEFAULT FALSE,
    counsellor_transfer_status VARCHAR(50),

    request_json JSON,
    response_json JSON,
    call_details_json JSON,

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    INDEX idx_call_sid (call_sid),
    INDEX idx_call_lead (lead_id),
    INDEX idx_call_status (status),

    CONSTRAINT fk_call_lead
        FOREIGN KEY (lead_id)
        REFERENCES leads(lead_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- 5. SPEAKER-WISE TRANSCRIPTS
CREATE TABLE ai_call_transcripts (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,

    call_log_id BIGINT UNSIGNED NOT NULL,

    turn_id VARCHAR(100),
    realtime_item_id VARCHAR(150),
    event_id VARCHAR(150),

    speaker ENUM(
        'assistant',
        'student',
        'system',
        'counsellor'
    ) NOT NULL,

    transcript_text LONGTEXT NOT NULL,

    language_code VARCHAR(20),

    start_ms BIGINT,
    end_ms BIGINT,

    is_final BOOLEAN DEFAULT TRUE,
    transcript_source ENUM('realtime', 'recording') DEFAULT 'realtime',

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

    INDEX idx_transcript_call (call_log_id),
    INDEX idx_transcript_turn (turn_id),

    CONSTRAINT fk_transcript_call
        FOREIGN KEY (call_log_id)
        REFERENCES ai_call_logs(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- 6. CALL EVENTS
CREATE TABLE ai_call_events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,

    call_log_id BIGINT UNSIGNED,

    call_sid VARCHAR(150),

    event_name VARCHAR(150) NOT NULL,
    event_json JSON,

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

    INDEX idx_event_call (call_log_id),
    INDEX idx_event_sid (call_sid),

    CONSTRAINT fk_event_call
        FOREIGN KEY (call_log_id)
        REFERENCES ai_call_logs(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
