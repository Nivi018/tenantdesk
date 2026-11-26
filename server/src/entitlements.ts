export function planAccess(status: string) {
  const tasksWritable = status === "active" || status === "trialing";
  return { tasksWritable, teamWritable: tasksWritable || status === "inactive" };
}
