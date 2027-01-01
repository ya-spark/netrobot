import {
  type Brand,
  brandFonts,
  type BrandLook,
  contrast,
  type Deck,
  type Slide,
  type UsedBrand,
} from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { sendFile } from './Artefacts.js';
import { served } from './base.js';
import { pageClass, pageStyle } from './Branded.js';
import { Icon } from './Icon.js';
import { PicturesFrom, SlideView } from './SlideView.js';
import { words } from './words.js';

/** Logos can be drawings too, but Word and PowerPoint want pictures. */
async function asPicture(file: File): Promise<Blob> {
  if (['image/png', 'image/jpeg', 'image/gif'].includes(file.type)) return file;
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    await image.decode().catch(() => {
      throw new Error(words.notAPicture);
    });
    const [width, height] = [image.naturalWidth || 300, image.naturalHeight || 150];
    // A drawing is sharp at any size.
    const scale = file.type === 'image/svg+xml' ? 1200 / Math.max(width, height) : 1;
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [Math.round(width * scale), Math.round(height * scale)];
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((done, fail) =>
      canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error(words.notAPicture)))),
    );
  } finally {
    URL.revokeObjectURL(address);
  }
}

const fresh: BrandLook & { name: string } = {
  name: '',
  ...{ accent: '#1f4e79', text: '#191919', back: '#ffffff' },
  ...{ headings: 'Calibri', font: 'Calibri', footer: '' },
};

const opening: Slide = { id: 'a', layout: 'title', title: words.brandTitle, text: '', notes: '' };
const chart: Slide = {
  ...{ id: 'b', layout: 'chart', title: words.brandChart, text: '', notes: '' },
  chart: {
    type: 'bar',
    labels: ['Q1', 'Q2', 'Q3'],
    series: [
      { name: 'A', values: [4, 6, 9] },
      { name: 'B', values: [3, 4, 5] },
      { name: 'C', values: [2, 2, 4] },
    ],
  },
};

const logoOf = ({ id, logo }: { id: string; logo?: string }) =>
  logo && served(`/api/brands/${id}/logo?${logo}`);

/** How a page and slides look with it. */
function Sample({ brand, logo }: { brand: UsedBrand; logo: string | undefined }) {
  const deck: Pick<Deck, 'theme' | 'brand'> = { theme: 'brand', brand };
  return (
    <div className="brand-sample" aria-hidden="true">
      <div className={`paper-holder ${pageClass(brand)}`} style={pageStyle(brand, logo)}>
        <div className="paper">
          <h1>{words.brandTitle}</h1>
          <p>{words.brandText}</p>
          <h2>{words.brandHead}</h2>
          <p>{words.brandText}</p>
        </div>
      </div>
      <PicturesFrom value={() => logo ?? ''}>
        <SlideView artefactId="" deck={deck} slide={opening} />
        <SlideView artefactId="" deck={deck} slide={chart} />
      </PicturesFrom>
    </div>
  );
}

function Form(props: { brand: Brand | undefined; done(id?: string): void; cancel(): void }) {
  const { brand } = props;
  const [look, setLook] = useState<BrandLook & { name: string }>(brand ?? fresh);
  const [file, setFile] = useState<{ blob: Blob; address: string } | null>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const set = (part: Partial<typeof look>) => setLook({ ...look, ...part });
  const logo = file === null ? undefined : (file?.address ?? (brand && logoOf(brand)));
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem((error as Error).message);
    }
    setBusy(false);
  };
  const choose = (chosen: File) =>
    void run(async () => {
      const blob = await asPicture(chosen);
      const reader = new FileReader();
      const address = await new Promise<string>((done) => {
        reader.onload = () => done(reader.result as string);
        reader.readAsDataURL(blob);
      });
      setFile({ blob, address });
    });
  const save = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { name, accent, second, text, back, headings, font, footer } = look;
      const { id } = await call<{ id: string }>(
        brand ? `/api/brands/${brand.id}` : '/api/brands',
        brand ? 'PUT' : 'POST',
        {
          ...{ name, accent, text, back, footer },
          ...{ headings: headings.trim() || 'Calibri', font: font.trim() || 'Calibri' },
          ...(second && { second }),
        },
      );
      if (file) await sendFile(`/api/brands/${id}/logo`, file.blob);
      if (file === null) await call(`/api/brands/${id}/logo`, 'DELETE');
      props.done(id);
    });
  };
  const colour = (name: 'accent' | 'second' | 'text' | 'back', label: string) => (
    <label className="brand-colour">
      <input
        type="color"
        value={look[name] ?? '#f47230'}
        onChange={(event) => set({ [name]: event.target.value })}
      />
      {label}
    </label>
  );
  return (
    <form className="card brand-form" onSubmit={save}>
      <label>
        {words.brandName}
        <input
          required
          autoFocus={!brand}
          maxLength={100}
          value={look.name}
          onChange={(event) => set({ name: event.target.value })}
        />
      </label>
      <div className="brand-logo-choice">
        {logo ? <img src={logo} alt={words.logo} /> : <span className="quiet">{words.noLogo}</span>}
        <label className="button choose-file">
          <Icon name="picture" /> {logo ? words.otherLogo : words.chooseLogo}
          <input
            type="file"
            accept="image/*"
            disabled={busy}
            onChange={(event) => {
              const [chosen] = event.target.files ?? [];
              event.target.value = '';
              if (chosen) choose(chosen);
            }}
          />
        </label>
        {logo && (
          <button type="button" className="plain" onClick={() => setFile(null)}>
            {words.takeAway}
          </button>
        )}
      </div>
      <fieldset className="brand-colours">
        <legend>{words.brandColours}</legend>
        {colour('accent', words.mainColour)}
        {look.second !== undefined ? (
          <>
            {colour('second', words.secondColour)}
            <button
              type="button"
              className="plain"
              aria-label={words.remove(words.secondColour)}
              title={words.takeAway}
              onClick={() => {
                const { second: _, ...rest } = look;
                setLook(rest);
              }}
            >
              <Icon name="close" />
            </button>
          </>
        ) : (
          <button type="button" className="plain" onClick={() => set({ second: '#f47230' })}>
            <Icon name="plus" /> {words.secondColour}
          </button>
        )}
        {colour('text', words.letterColour)}
        {colour('back', words.slideBack)}
      </fieldset>
      {contrast(look.text, look.back) < 4.5 && <p className="notice">{words.hardToRead}</p>}
      <div className="brand-fonts">
        {(['headings', 'font'] as const).map((name) => (
          <label key={name}>
            {name === 'font' ? words.textFont : words.headingFont}
            <input
              list="brand-fonts"
              maxLength={60}
              pattern="[\p{L}\p{N} _\-]+"
              value={look[name]}
              onChange={(event) => set({ [name]: event.target.value })}
            />
          </label>
        ))}
        <datalist id="brand-fonts">
          {brandFonts.map((one) => (
            <option key={one} value={one} />
          ))}
        </datalist>
      </div>
      <p className="quiet">{words.fontNote}</p>
      <label>
        {words.brandFooter}
        <input
          maxLength={200}
          placeholder={words.brandFooterSample}
          value={look.footer}
          onChange={(event) => set({ footer: event.target.value })}
        />
      </label>
      <Sample brand={{ ...look, id: 'sample', ...(logo && { logo: 'logo' }) }} logo={logo} />
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      <p>
        <button type="submit" className="primary" disabled={busy}>
          {words.save}
        </button>{' '}
        <button type="button" onClick={props.cancel}>
          {words.cancel}
        </button>
      </p>
    </form>
  );
}

/** The brands of the person, which everything new gets by itself. */
export function Brands() {
  const { value, problem, reload } = useLoaded<Brand[]>('/api/brands');
  const [open, setOpen] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [changed, setChanged] = useState<number>();
  const run = async (work: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      await work();
    } catch (error) {
      setFailed((error as Error).message);
    }
    await reload();
  };
  const form = (brand?: Brand) => (
    <Form
      key={brand?.id ?? 'new'}
      brand={brand}
      cancel={() => setOpen(undefined)}
      done={(id) => {
        setOpen(undefined);
        setChanged(undefined);
        setSaved(id);
        void reload();
      }}
    />
  );
  return (
    <>
      <p className="quiet">{words.brandsNote}</p>
      {(failed ?? problem) && (
        <p className="notice" role="alert">
          {failed ?? problem}
        </p>
      )}
      {value?.map((brand) =>
        open === brand.id ? (
          form(brand)
        ) : (
          <div className="card" key={brand.id}>
            <div className="brand-head">
              {brand.logo && <img src={logoOf(brand)} alt="" />}
              <h2>{brand.name}</h2>
              {brand.isUsual && <span className="badge">{words.usualBrand}</span>}
              <span className="brand-dots" aria-hidden="true">
                {[brand.accent, ...(brand.second ? [brand.second] : []), brand.text].map(
                  (colour, at) => (
                    <i key={at} style={{ background: colour }} />
                  ),
                )}
              </span>
            </div>
            <p className="quiet">{words.brandUsed(brand.used)}</p>
            {saved === brand.id && brand.used > 0 && (
              <p className="notice decide" role="status">
                <span>{words.restyleAsk(brand.used)}</span>
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    void run(async () => {
                      const path = `/api/brands/${brand.id}/restyle`;
                      setChanged((await call<{ changed: number }>(path, 'POST')).changed);
                      setSaved(undefined);
                    })
                  }
                >
                  {words.restyle}
                </button>
                <button type="button" onClick={() => setSaved(undefined)}>
                  {words.leaveThem}
                </button>
              </p>
            )}
            <p>
              <button type="button" onClick={() => setOpen(brand.id)}>
                {words.edit}
              </button>{' '}
              <button
                type="button"
                onClick={() =>
                  void run(() =>
                    call('/api/brands/usual', 'PUT', { brandId: brand.isUsual ? null : brand.id }),
                  )
                }
              >
                {brand.isUsual ? words.notUsual : words.makeUsual}
              </button>{' '}
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (!confirm(words.confirmDeleteBrand(brand.name))) return;
                  void run(() => call(`/api/brands/${brand.id}`, 'DELETE'));
                }}
              >
                {words.deleteBrand}
              </button>
            </p>
          </div>
        ),
      )}
      {changed !== undefined && <p role="status">{words.restyled(changed)}</p>}
      {open === 'new'
        ? form()
        : value && (
            <button type="button" className="primary" onClick={() => setOpen('new')}>
              <Icon name="plus" /> {words.newBrand}
            </button>
          )}
    </>
  );
}
