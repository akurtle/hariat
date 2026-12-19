/** A short message over the map, e.g. when location is unavailable. */
export function LocationNotice({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div className="location-notice" role="status">
      <span>{message}</span>
      <button type="button" className="location-notice__close" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
