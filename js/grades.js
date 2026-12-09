export function courseGradeAverages(taskSubmissions, examAttempts) {
  const percentages = new Map();
  const add = (uid, percentage) => {
    if (!uid || !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
      throw new Error("Se encontró una calificación inválida. Revisa las evaluaciones del curso.");
    }
    if (!percentages.has(uid)) percentages.set(uid, []);
    percentages.get(uid).push(percentage);
  };

  for (const submission of taskSubmissions) {
    if (submission.grade === undefined || submission.grade === null) continue;
    if (typeof submission.grade !== "number") throw new Error("Se encontró una calificación de tarea inválida.");
    add(submission.id, submission.grade);
  }
  for (const attempt of examAttempts) {
    if (!attempt.submittedAt || attempt.score === undefined || attempt.score === null) continue;
    if (!Number.isInteger(attempt.score) || !Number.isInteger(attempt.questionCount) ||
        attempt.questionCount <= 0 || attempt.score < 0 || attempt.score > attempt.questionCount) {
      throw new Error("Se encontró una calificación de prueba inválida.");
    }
    add(attempt.id, attempt.score / attempt.questionCount * 100);
  }

  return new Map(Array.from(percentages, ([uid, grades]) => [
    uid, { average: 1 + 6 * grades.reduce((sum, grade) => sum + grade, 0) / grades.length / 100, count: grades.length }
  ]));
}
