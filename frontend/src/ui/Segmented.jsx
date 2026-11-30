// A segmented control whose white "thumb" slides to the chosen option.
export default function Segmented({ label, options, value, onChange }) {
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div className="segmented" role="group" aria-label={label} style={{ "--n": options.length }}>
      <span
        className="segmented-thumb"
        aria-hidden="true"
        style={{ transform: `translateX(calc(${index} * (100% + 3px)))` }}
      />
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={(e) => onChange(o.value, e)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
