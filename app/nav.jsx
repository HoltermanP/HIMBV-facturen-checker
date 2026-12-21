'use client';

import { usePathname } from 'next/navigation';

const LINKS = [
  ['/', 'Start'],
  ['/check', 'Bank & bonnen'],
  ['/inkoop', 'Inkoop'],
  ['/verkoop', 'Verkoop'],
  ['/wv', 'W&V'],
  ['/boekhouding', 'Boekhouding'],
  ['/verstuurd', 'Verstuurd'],
  ['/administratie', 'Administraties'],
];

// Vaste navigatiebalk bovenaan elke pagina (niet op de afdrukbare factuur).
export default function Nav() {
  const path = usePathname() || '/';
  if (path.startsWith('/verkoop/factuur')) return null;
  const active = (href) => (href === '/' ? path === '/' : path.startsWith(href));
  return (
    <nav className="topnav">
      <div className="topnav-inner">
        <a href="/" className="brand"><span className="brand-mark">H</span><span className="brand-name">HIM Boekhouding</span></a>
        <div className="navlinks">
          {LINKS.map(([href, label]) => (
            <a key={href} href={href} className={`navlink${active(href) ? ' active' : ''}`}>{label}</a>
          ))}
        </div>
      </div>
    </nav>
  );
}
