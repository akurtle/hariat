import type { LatLng } from "@hariat/shared";
import { useState } from "react";
import { clearSimulated, simulateClosure } from "../api";
import { stretchAhead } from "../drive";
import type { SimulatedDrive } from "../useSimulatedDrive";

interface Props {
  drive: SimulatedDrive;
  path: LatLng[] | null;
  /** Checks for disruptions now instead of at the next refresh. */
  onChanged: () => void;
}

/** VITE_DEMO_TOOLS=on: drive the route without leaving the desk, and close a road on it. */
export function DemoTools({ drive, path, onChanged }: Props) {
  const [message, setMessage] = useState<string | null>(null);
  const ready = !!path && path.length > 1;
  const run = (work: Promise<unknown>, done: string) => {
    setMessage(null);
    work.then(
      () => {
        setMessage(done);
        onChanged();
      },
      (err: unknown) => setMessage(err instanceof Error ? err.message : "That didn't work."),
    );
  };
  const closeRoad = () => {
    const geometry = path && stretchAhead(path);
    if (!geometry) setMessage("Too close to the end to close a road.");
    else run(simulateClosure(geometry), "A simulated closure is on your route.");
  };
  return (
    <fieldset className="demo-tools">
      <legend>Demo tools (simulated)</legend>
      {drive.position ? (
        <>
          <button type="button" className="text-button" onClick={drive.stop}>
            Stop the simulated drive
          </button>
          <button type="button" className="text-button" onClick={drive.leaveRoute}>
            Leave the route
          </button>
        </>
      ) : (
        <button
          type="button"
          className="text-button"
          disabled={!ready}
          onClick={() => ready && drive.start(path)}
        >
          Simulate the drive
        </button>
      )}
      <button type="button" className="text-button" disabled={!ready} onClick={closeRoad}>
        Close the road ahead
      </button>
      <button
        type="button"
        className="text-button"
        onClick={() => run(clearSimulated(), "Simulated closures cleared.")}
      >
        Clear closures
      </button>
      {message && <p role="status">{message}</p>}
    </fieldset>
  );
}
