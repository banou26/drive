import { css } from '@emotion/react'
import { Github } from 'lucide-react'
import { Link } from 'wouter'

const REPOSITORY = 'https://github.com/banou26/drive'

const style = css`
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--muted);
  font-size: 13px;

  a:hover {
    color: var(--text);
    text-decoration: underline;
  }

  a:last-of-type {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
  }
`

/** Where Drive says what it keeps and shows its code. */
const About = () => (
  <div css={style}>
    <Link href="/privacy">Privacy</Link>
    <a href={REPOSITORY} target="_blank" rel="noopener noreferrer" aria-label="GitHub" title="GitHub">
      <Github size={16} aria-hidden />
    </a>
  </div>
)

export default About
