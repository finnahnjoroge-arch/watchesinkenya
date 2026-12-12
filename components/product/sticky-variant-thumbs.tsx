"use client";

import clsx from "clsx";
import { useProduct, useUpdateURL } from "components/product/product-context";
import { Product } from "lib/sfcc/types";
import { getCloudinaryUrl } from "lib/utils";
import { startTransition } from "react";

export function StickyVariantThumbs({ product }: { product: Product }) {
  const { state, updateOption, updateImage } = useProduct();
  const updateURL = useUpdateURL();

  const options = product.options || [];
  const variants = product.variants || [];
  const images = product.images || [];

  const imageFor = (optionName: string, valueName: string): string | undefined =>
    variants.find(
      (v) =>
        v.image?.url &&
        (v.selectedOptions || []).some(
          (o) => o.name.toLowerCase() === optionName.toLowerCase() && o.value === valueName,
        ),
    )?.image?.url;

  // Use the first option whose values have variant photos.
  const option = options.find((o) => (o.values || []).some((v) => !!imageFor(o.name, v.name)));
  if (!option) return null;

  const key = option.name.toLowerCase();
  const selectedName = state[key];

  const select = (valueName: string) => {
    startTransition(() => {
      const optionState = updateOption(key, valueName);
      let combined = optionState;
      const matched = variants.find((v) =>
        (v.selectedOptions || []).every((o) => optionState[o.name.toLowerCase()] === o.value),
      );
      if (matched?.image) {
        const idx = images.findIndex((i) => i && i.url === matched.image!.url);
        if (idx >= 0) {
          updateImage(idx.toString());
          combined = { ...optionState, image: idx.toString() };
        }
      }
      updateURL(combined);
    });
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
      <div className="min-w-0 leading-tight">
        <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
          Selected variant:
        </p>
        <p className="mt-0.5 truncate text-xs font-bold text-neutral-900">{selectedName}</p>
      </div>
      <div className="scrollbar-hide flex max-w-[172px] gap-2 overflow-x-auto py-0.5">
        {(option.values || []).map((value) => {
          const img = imageFor(option.name, value.name);
          const isActive = selectedName === value.name;
          const available = variants.some(
            (v) =>
              v.availableForSale &&
              (v.selectedOptions || []).some(
                (o) => o.name.toLowerCase() === key && o.value === value.name,
              ),
          );
          return (
            <button
              key={value.id}
              type="button"
              disabled={!available}
              onClick={() => select(value.name)}
              aria-label={`${option.name}: ${value.name}`}
              className={clsx(
                "relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border-2 bg-neutral-100 transition",
                isActive ? "border-neutral-900 ring-2 ring-neutral-900/20" : "border-neutral-200",
                !available && "opacity-40",
              )}
            >
              {img && (
                <img
                  src={getCloudinaryUrl(img, { width: 120 })}
                  alt={value.name}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              )}
              {isActive && (
                <span className="absolute bottom-0 right-0 flex h-4 w-4 items-center justify-center rounded-tl-md bg-neutral-900 text-white">
                  <svg className="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
