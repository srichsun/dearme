import { useEffect, useState } from "react";
import { getJSON } from "../api";
import { useLang } from "./i18n";

// The first thing on opening: the goal, in the person's own words, on a
// black screen. A tap or a few seconds and it fades into the app.
export default function GoalSplash({ onDone }) {
  const { t } = useLang();
  const [goal, setGoal] = useState(undefined); // undefined = loading
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    getJSON("/api/today").then((d) => setGoal(d?.goal || null));
  }, []);

  function leave() {
    if (leaving) return;
    setLeaving(true);
    setTimeout(onDone, 450);
  }

  // Long enough to read it, not long enough to be in the way.
  useEffect(() => {
    if (goal === undefined) return;
    const timer = setTimeout(leave, goal ? 4500 : 2500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goal]);

  return (
    <div className={"splash" + (leaving ? " leaving" : "")} onClick={leave} role="button" tabIndex={0}>
      <p className="splasheyebrow">{t("rememberGoal")}</p>
      {goal === undefined ? null : goal ? (
        <p className="splashgoal">{goal}</p>
      ) : (
        <p className="splashgoal empty">{t("noGoalYet")}</p>
      )}
      <p className="splashhint">{t("tapToContinue")}</p>
    </div>
  );
}
