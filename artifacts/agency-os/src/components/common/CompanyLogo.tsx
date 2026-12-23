import React, { useState } from "react";

export interface CompanyLogoProps {
  /**
   * Layout variant:
   * - "sidebar": Logo icon/badge + title and subtitle
   * - "login": Larger logo badge + title & subtitle centered
   * - "compact": Logo icon/badge only
   * - "full": Full logo graphic or mark + text inline
   */
  variant?: "sidebar" | "login" | "compact" | "full";
  /**
   * Optional custom size for the logo mark in pixels (e.g., 36, 40, 48, 64)
   */
  size?: number;
  /**
   * Optional custom logo URL (e.g. from settings).
   * If provided and valid, it will attempt to display.
   * Without one, or if it fails to load, the built-in Agency OS mark is shown.
   */
  logoUrl?: string;
  /**
   * Whether to show title text beside or below the logo
   */
  showText?: boolean;
  /**
   * Whether to show subtitle text
   */
  showSubtitle?: boolean;
  /**
   * Custom title text override
   */
  titleText?: string;
  /**
   * Custom subtitle text override
   */
  subtitleText?: string;
  /**
   * Additional container className
   */
  className?: string;
  /**
   * Additional image / mark className
   */
  imgClassName?: string;
}

/** The Agency OS mark, drawn inline so it needs no network request. Same drawing as `public/logo.svg`. */
export const AgencyOsMark: React.FC<{ size?: number; className?: string }> = ({ size = 36, className = "" }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 512 512"
    className={`shrink-0 select-none ${className}`}
    style={{ width: `${size}px`, height: `${size}px` }}
    role="img"
    aria-label="Agency OS logo"
  >
    <rect width="512" height="512" rx="112" fill="#6D28D9" />
    <rect x="120" y="128" width="72" height="256" rx="24" fill="#FFFFFF" />
    <rect x="220" y="128" width="72" height="176" rx="24" fill="#FFFFFF" fillOpacity="0.85" />
    <rect x="320" y="128" width="72" height="112" rx="24" fill="#FFFFFF" fillOpacity="0.7" />
  </svg>
);

export const CompanyLogo: React.FC<CompanyLogoProps> = ({
  variant = "sidebar",
  size,
  logoUrl,
  showText = true,
  showSubtitle = true,
  titleText = "Agency OS",
  subtitleText = "Agency management",
  className = "",
  imgClassName = "",
}) => {
  const [imgError, setImgError] = useState(false);

  // Determine size based on variant if not explicitly provided
  const markSize =
    size ??
    (variant === "login" ? 56 : variant === "sidebar" ? 36 : variant === "compact" ? 32 : 36);

  const primarySrc = logoUrl?.trim() ?? "";

  const handleImageError = () => {
    if (process.env.NODE_ENV === "development") {
      console.warn(`[CompanyLogo] Failed to load logo from URL: "${primarySrc}". Falling back to the built-in mark.`);
    }
    setImgError(true);
  };

  const renderLogoMark = () => {
    if (!imgError && primarySrc) {
      return (
        <div
          className={`flex items-center justify-center shrink-0 overflow-hidden ${imgClassName}`}
          style={{ width: `${markSize}px`, height: `${markSize}px` }}
        >
          <img
            src={primarySrc}
            alt={titleText}
            onError={handleImageError}
            className="w-full h-full object-contain select-none transition-opacity duration-200"
            style={{ width: "100%", height: "100%", objectFit: "contain" }}
          />
        </div>
      );
    }

    return <AgencyOsMark size={markSize} className={imgClassName} />;
  };

  if (variant === "compact") {
    return (
      <div className={`inline-flex items-center justify-center shrink-0 ${className}`}>
        {renderLogoMark()}
      </div>
    );
  }

  if (variant === "login") {
    return (
      <div className={`flex flex-col items-center gap-3 ${className}`}>
        <div className="flex items-center justify-center shrink-0 drop-shadow-md">
          {renderLogoMark()}
        </div>
        {(showText || showSubtitle) && (
          <div className="text-center">
            {showText && <h1 className="text-2xl font-bold text-foreground tracking-tight">{titleText}</h1>}
            {showSubtitle && <p className="text-sm font-medium text-muted-foreground">{subtitleText}</p>}
          </div>
        )}
      </div>
    );
  }

  // Sidebar or full variant (default)
  return (
    <div className={`flex items-center gap-2.5 shrink-0 ${className}`}>
      <div className="flex items-center justify-center shrink-0">
        {renderLogoMark()}
      </div>
      {(showText || showSubtitle) && (
        <div className="min-w-0">
          {showText && (
            <p className="text-sm font-semibold leading-tight font-heading text-foreground truncate">
              {titleText}
            </p>
          )}
          {showSubtitle && (
            <p className="text-xs text-muted-foreground leading-tight truncate">
              {subtitleText}
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default CompanyLogo;
