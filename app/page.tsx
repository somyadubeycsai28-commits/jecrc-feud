import Link from 'next/link';

/**
 * Launcher. Deliberately static — it is the one page that must render even if
 * localStorage is empty or corrupt, so the tech team always has a way in.
 */
export default function Home() {
  return (
    <main className="center-screen">
      <div className="center-inner">
        <p className="kicker">Family Feud · College Edition</p>
        <h1 className="mega-title">JECRC FEUD</h1>
        <p className="mega-sub">Fresher&rsquo;s Party</p>

        <div className="home-grid" style={{ marginTop: '2vh' }}>
          <Link href="/admin" className="home-card">
            <span className="step">Step 1 · before the event</span>
            <h3>Admin</h3>
            <p>
              Upload your questions and the audience name list. Type them in, paste a
              block, or import a CSV/JSON file. Nothing is pre-filled &mdash; the
              content is entirely yours.
            </p>
          </Link>

          <Link href="/board" className="home-card">
            <span className="step">Step 2 · on the projector</span>
            <h3>Board</h3>
            <p>
              The clean screen the audience sees. Open this one, drag it to the
              projector and press <b>F</b> for fullscreen. Speakers plug in here.
            </p>
          </Link>

          <Link href="/control" className="home-card">
            <span className="step">Step 3 · on your laptop</span>
            <h3>Control</h3>
            <p>
              The hidden panel only your tech team sees. Spin for a random person,
              reveal answers, add strikes, award points and move between rounds.
            </p>
          </Link>
        </div>

        <p className="hint" style={{ maxWidth: 640, marginTop: '2vh' }}>
          Both windows stay in sync automatically on the same laptop &mdash; no internet,
          no login, no server. Open <b>Board</b> on the projector screen and{' '}
          <b>Control</b> on your own screen, and drive the game from Control.
        </p>
      </div>
    </main>
  );
}
