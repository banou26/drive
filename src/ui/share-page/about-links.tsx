import { linksStyle } from './frame'

/** "Report this …" when there is something to report, and "Privacy". */
const AboutLinks = ({ report }: { report: { href: string, label: string } | null }) => (
  <nav css={linksStyle} aria-label="About this page">
    {report ? <a href={report.href}>{report.label}</a> : null}
    <a href="/privacy">Privacy</a>
  </nav>
)

export default AboutLinks
