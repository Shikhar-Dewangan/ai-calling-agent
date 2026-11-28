
import { pool } from '../config/db.js';

export const createCourse = async (data) => {
  const {
    course_name,
    description,
    eligibility,
    duration,
    degree_type,
    course_details,
    is_active = true
  } = data;

  const [result] = await pool.execute(
    `INSERT INTO courses
     (course_name, description, eligibility, duration,
      degree_type, course_details, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      course_name,
      description || null,
      eligibility || null,
      duration || null,
      degree_type || null,
      course_details == null ? null : JSON.stringify(course_details),
      is_active
    ]
  );

  return result.insertId;
};

export const getAllCourses = async () => {
  const [rows] = await pool.execute(
    `SELECT * FROM courses
     WHERE is_active = TRUE
     ORDER BY course_name ASC`
  );

  return rows;
};

export const getCourseById = async (id) => {
  const [rows] = await pool.execute(
    'SELECT * FROM courses WHERE id = ? LIMIT 1',
    [id]
  );

  return rows[0] || null;
};

export const getCourseByName = async (courseName) => {
  const [rows] = await pool.execute(
    `SELECT * FROM courses
     WHERE course_name = ? AND is_active = TRUE
     LIMIT 1`,
    [courseName]
  );

  return rows[0] || null;
};
