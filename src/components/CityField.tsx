"use client";

import { useMemo, useRef, useState } from "react";

const NEW_CITY_OPTION = "__new_city__";

function startsWithUppercase(value: string): boolean {
  const first = value.charAt(0);
  return first !== first.toLowerCase() && first === first.toUpperCase();
}

export function normalizeExistingCities(
  cities: (string | null | undefined)[]
): string[] {
  const groups = new Map<string, Map<string, number>>();
  for (const raw of cities) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    let variants = groups.get(lower);
    if (!variants) {
      variants = new Map<string, number>();
      groups.set(lower, variants);
    }
    variants.set(trimmed, (variants.get(trimmed) ?? 0) + 1);
  }

  const canonical: string[] = [];
  for (const variants of groups.values()) {
    const ranked = [...variants.entries()].sort(([a, countA], [b, countB]) => {
      if (countB !== countA) return countB - countA;
      const upperA = startsWithUppercase(a);
      const upperB = startsWithUppercase(b);
      if (upperA !== upperB) return upperA ? -1 : 1;
      return a.localeCompare(b);
    });
    canonical.push(ranked[0][0]);
  }

  return canonical.sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" })
  );
}

export function resolveCanonicalCity(
  value: string,
  existingCities: string[]
): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const match = existingCities.find((city) => city.toLowerCase() === lower);
  return match ?? trimmed;
}

export default function CityField({
  id,
  value,
  onChange,
  existingCities,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  existingCities: string[];
  placeholder?: string;
}) {
  const [isAddingCustom, setIsAddingCustom] = useState(false);
  const customInputRef = useRef<HTMLInputElement>(null);

  const options = useMemo(
    () => normalizeExistingCities(existingCities),
    [existingCities]
  );

  const canonicalByLower = useMemo(() => {
    const map = new Map<string, string>();
    for (const city of options) {
      map.set(city.toLowerCase(), city);
    }
    return map;
  }, [options]);

  if (options.length === 0) {
    return (
      <input
        id={id}
        type="text"
        className="input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? "e.g. Cupertino"}
      />
    );
  }

  const exactMatch = options.includes(value);
  const showCustomInput =
    isAddingCustom || (value.trim() !== "" && !exactMatch);
  const selectValue = showCustomInput ? NEW_CITY_OPTION : value;
  const trimmedValue = value.trim();
  const canonicalMatch =
    trimmedValue !== ""
      ? canonicalByLower.get(trimmedValue.toLowerCase())
      : undefined;

  return (
    <>
      <select
        id={id}
        className="select"
        value={selectValue}
        onChange={(e) => {
          const next = e.target.value;
          if (next === NEW_CITY_OPTION) {
            setIsAddingCustom(true);
            if (exactMatch) {
              onChange("");
            }
            requestAnimationFrame(() => {
              customInputRef.current?.focus();
            });
          } else {
            setIsAddingCustom(false);
            onChange(next);
          }
        }}
      >
        <option value="">— Select city —</option>
        {options.map((city) => (
          <option key={city} value={city}>
            {city}
          </option>
        ))}
        <option value={NEW_CITY_OPTION}>+ Add new city…</option>
      </select>
      {showCustomInput && (
        <>
          <input
            ref={customInputRef}
            id={`${id}-custom`}
            type="text"
            className="input"
            aria-label="New city name"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => {
              const match = canonicalByLower.get(value.trim().toLowerCase());
              if (match) {
                onChange(match);
                setIsAddingCustom(false);
              }
            }}
            placeholder={placeholder ?? "Enter new city name"}
          />
          {canonicalMatch && (
            <p className="form-hint">
              Matches existing city &ldquo;{canonicalMatch}&rdquo; — will use
              existing spelling.
            </p>
          )}
        </>
      )}
    </>
  );
}
