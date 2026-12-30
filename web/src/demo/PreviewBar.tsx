import { PERSONAS, type Persona } from './mock';

/** A thin strip at the top of the preview: what this is, and whose eyes you're looking through. */
export function PreviewBar({ persona, onChange }: { persona: Persona | 'signin'; onChange: (p: Persona | 'signin') => void }) {
  return (
    <div className="preview-bar" role="region" aria-label="Preview">
      <span>
        <b>Preview</b> with sandbox sample data. Changes stay on this page until you reload it.
      </span>
      <label>
        Viewing as{' '}
        <select value={persona} onChange={(e) => onChange(e.target.value as Persona | 'signin')}>
          {PERSONAS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          <option value="signin">Signed out (sign-in screen)</option>
        </select>
      </label>
    </div>
  );
}
