import { useEffect, useState } from "react";

// The first thing on opening: the number, on a black screen. A tap or a
// couple of seconds and it fades into the app.
export default function GoalSplash({ onDone }) {
  const [leaving, setLeaving] = useState(false);

  function leave() {
    if (leaving) return;
    setLeaving(true);
    setTimeout(onDone, 450);
  }

  useEffect(() => {
    const timer = setTimeout(leave, 2500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={"splash" + (leaving ? " leaving" : "")} onClick={leave} role="button" tabIndex={0}>
      <p className="splashgoal">Be Sexy</p>
    </div>
  );
}
