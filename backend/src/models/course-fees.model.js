
import { pool } from '../config/db.js';

export const createCourseFee = async (data) => {
  const {
    course_id,
    academic_year,
    tuition_fee,
    admission_fee,
    other_fees,
    scholarship_details,
    additional_information
  } = data;

  const [result] = await pool.execute(
    `INSERT INTO course_fees
     (course_id, academic_year, tuition_fee, admission_fee,
      other_fees, scholarship_details, additional_information)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      course_id,
      academic_year || null,
      tuition_fee ?? null,
      admission_fee ?? null,
      other_fees ?? null,
      scholarship_details || null,
      additional_information == null
        ? null
        : JSON.stringify(additional_information)
    ]
  );

  return result.insertId;
};

export const getFeesByCourseId = async (courseId) => {
  const [rows] = await pool.execute(
    `SELECT * FROM course_fees
     WHERE course_id = ?
     ORDER BY academic_year DESC`,
    [courseId]
  );

  return rows;
};

export const getLatestFeesByCourseId = async (courseId) => {
  const [rows] = await pool.execute(
    `SELECT * FROM course_fees
     WHERE course_id = ?
     ORDER BY academic_year DESC, id DESC
     LIMIT 1`,
    [courseId]
  );

  return rows[0] || null;
};
