const cells = [1, 0.15, 0.15, 0.45, 1, 0.15, 1, 0.15, 0.15];

export function SessionActivitySpinner() {
  return (
    <span className="sidebar-session-loader" aria-hidden="true">
      {cells.map((opacity, index) => (
        <span key={index} style={{ opacity }} />
      ))}
    </span>
  );
}
