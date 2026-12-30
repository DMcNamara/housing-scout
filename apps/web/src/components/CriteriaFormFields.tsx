import {
  type AgeTier,
  DEFAULT_DIGEST_TIME_LOCAL,
  DEFAULT_TIMEZONE,
  isValidLocalTimeHHMM,
  type LaundryPreference,
  type PetSpecies,
  type StructuredCriteria,
  type VoucherType,
} from '@housing-scout/shared';
import { useId } from 'react';

export interface PresetArea {
  id: string;
  label: string;
  state: 'NY' | 'MA';
  countyOrBorough: string;
}

export const PRESET_AREAS: ReadonlyArray<PresetArea> = [
  { id: 'nassau', label: 'Nassau County, NY', state: 'NY', countyOrBorough: 'Nassau' },
  { id: 'suffolk', label: 'Suffolk County, NY', state: 'NY', countyOrBorough: 'Suffolk' },
  { id: 'queens', label: 'Queens, NY', state: 'NY', countyOrBorough: 'Queens' },
  { id: 'brooklyn', label: 'Brooklyn, NY', state: 'NY', countyOrBorough: 'Brooklyn' },
  { id: 'boston', label: 'Greater Boston, MA', state: 'MA', countyOrBorough: 'Greater Boston' },
];

export const US_TIMEZONE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'America/New_York', label: 'Eastern Time (New York / Boston)' },
  { value: 'America/Chicago', label: 'Central Time (Chicago)' },
  { value: 'America/Denver', label: 'Mountain Time (Denver)' },
  { value: 'America/Los_Angeles', label: 'Pacific Time (Los Angeles)' },
];

const BEDROOM_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: 'Studio or larger' },
  { value: 1, label: '1+ Bedroom' },
  { value: 2, label: '2+ Bedrooms' },
  { value: 3, label: '3+ Bedrooms' },
];

const LAUNDRY_OPTIONS: ReadonlyArray<{ value: LaundryPreference; label: string }> = [
  { value: 'any', label: 'Any laundry option' },
  { value: 'in_building', label: 'Laundry in building' },
  { value: 'in_unit', label: 'Washer & dryer in unit' },
];

const AGE_TIER_OPTIONS: ReadonlyArray<{ value: AgeTier; label: string }> = [
  { value: 'unspecified', label: 'Prefer not to say / unspecified' },
  { value: 'under_55', label: 'Under 55' },
  { value: '55_to_61', label: '55 to 61' },
  { value: '62_to_64', label: '62 to 64' },
  { value: '65_plus', label: '65 or older' },
];

const VOUCHER_OPTIONS: ReadonlyArray<{ value: VoucherType; label: string }> = [
  { value: 'section_8', label: 'Section 8 Housing Choice Voucher' },
  { value: 'cityfheps', label: 'CityFHEPS (NYC)' },
  { value: 'mrvp', label: 'MRVP (Massachusetts)' },
  { value: 'other', label: 'Other rental voucher' },
];

const PET_SPECIES_OPTIONS: ReadonlyArray<{ value: PetSpecies; label: string }> = [
  { value: 'dog', label: 'Dog' },
  { value: 'cat', label: 'Cat' },
  { value: 'other', label: 'Other pet' },
];

export interface CriteriaFormState {
  name: string;
  selectedPresetIds: string[];
  customTowns: string;
  maxMonthlyRent: string;
  minBedrooms: number;
  elevatorOrGroundFloorRequired: boolean;
  stepFreeEntranceRequired: boolean;
  adaBathroomRequired: boolean;
  petsRequired: boolean;
  petSpecies: PetSpecies[];
  maxPetWeightLbs: string;
  isServiceOrEsa: boolean;
  laundry: LaundryPreference;
  parkingRequired: boolean;
  centralAcPreferred: boolean;
  nearTransitPreferred: boolean;
  householdSize: number;
  ageTier: AgeTier;
  applicantAge: string;
  vouchers: VoucherType[];
  voucherPaymentStandardUsd: string;
  annualGrossIncomeUsd: string;
  includeWaitlistsAndLotteries: boolean;
  timezone: string;
  digestTimeLocal: string;
}

export function createInitialCriteriaFormState(): CriteriaFormState {
  return {
    name: '',
    selectedPresetIds: ['nassau'],
    customTowns: '',
    maxMonthlyRent: '1600',
    minBedrooms: 1,
    elevatorOrGroundFloorRequired: true,
    stepFreeEntranceRequired: true,
    adaBathroomRequired: false,
    petsRequired: false,
    petSpecies: [],
    maxPetWeightLbs: '',
    isServiceOrEsa: false,
    laundry: 'in_building',
    parkingRequired: false,
    centralAcPreferred: true,
    nearTransitPreferred: true,
    householdSize: 1,
    ageTier: '65_plus',
    applicantAge: '',
    vouchers: [],
    voucherPaymentStandardUsd: '',
    annualGrossIncomeUsd: '',
    includeWaitlistsAndLotteries: true,
    timezone: DEFAULT_TIMEZONE,
    digestTimeLocal: DEFAULT_DIGEST_TIME_LOCAL,
  };
}

export function criteriaStateFromHunt(hunt: {
  name: string;
  timezone: string;
  digestTimeLocal: string;
  structuredCriteria: StructuredCriteria;
}): CriteriaFormState {
  const { structuredCriteria: c } = hunt;
  const presetIds: string[] = [];
  const customTownsList: string[] = [];

  for (const j of c.jurisdictions) {
    const matched = PRESET_AREAS.find(
      (p) =>
        p.state === j.state &&
        p.countyOrBorough.toLowerCase() === (j.countyOrBorough ?? '').toLowerCase(),
    );
    if (matched && !presetIds.includes(matched.id)) {
      presetIds.push(matched.id);
    }
    if (j.municipalities) {
      for (const town of j.municipalities) {
        if (!customTownsList.includes(town)) customTownsList.push(town);
      }
    }
  }

  return {
    name: hunt.name,
    selectedPresetIds: presetIds.length > 0 ? presetIds : ['nassau'],
    customTowns: customTownsList.join(', '),
    maxMonthlyRent: String(c.maxMonthlyRent),
    minBedrooms: c.minBedrooms,
    elevatorOrGroundFloorRequired: c.accessibility.elevatorOrGroundFloorRequired,
    stepFreeEntranceRequired: c.accessibility.stepFreeEntranceRequired,
    adaBathroomRequired: c.accessibility.adaBathroomRequired,
    petsRequired: c.pets.required,
    petSpecies: c.pets.species ?? [],
    maxPetWeightLbs: c.pets.maxWeightLbs !== undefined ? String(c.pets.maxWeightLbs) : '',
    isServiceOrEsa: Boolean(c.pets.isServiceOrEsa),
    laundry: c.amenities.laundry,
    parkingRequired: c.amenities.parkingRequired,
    centralAcPreferred: c.amenities.centralAcPreferred,
    nearTransitPreferred: c.amenities.nearTransitPreferred,
    householdSize: c.eligibility.householdSize,
    ageTier: c.eligibility.ageTier,
    applicantAge:
      c.eligibility.applicantAge !== undefined ? String(c.eligibility.applicantAge) : '',
    vouchers: c.eligibility.vouchers,
    voucherPaymentStandardUsd:
      c.eligibility.voucherPaymentStandardUsd !== undefined
        ? String(c.eligibility.voucherPaymentStandardUsd)
        : '',
    annualGrossIncomeUsd:
      c.eligibility.annualGrossIncomeUsd !== undefined
        ? String(c.eligibility.annualGrossIncomeUsd)
        : '',
    includeWaitlistsAndLotteries: c.eligibility.includeWaitlistsAndLotteries,
    timezone: hunt.timezone,
    digestTimeLocal: hunt.digestTimeLocal,
  };
}

function parseOptionalPositiveNumber(raw: string): number | undefined | null {
  const cleaned = raw.replaceAll(',', '').replaceAll('$', '').trim();
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function parseOptionalNonNegativeNumber(raw: string): number | undefined | null {
  const cleaned = raw.replaceAll(',', '').replaceAll('$', '').trim();
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

export function validateAndBuildCriteria(state: CriteriaFormState): {
  errors: Record<string, string>;
  payload?: {
    name: string;
    timezone: string;
    digestTimeLocal: string;
    structuredCriteria: StructuredCriteria;
  };
} {
  const errors: Record<string, string> = {};
  const trimmedName = state.name.trim();
  if (!trimmedName) {
    errors.name = 'Please give this housing search a short name.';
  }

  const municipalities = state.customTowns
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (state.selectedPresetIds.length === 0) {
    errors.areas = 'Please select at least one area where you would like to live.';
  }

  const rentValue = parseOptionalPositiveNumber(state.maxMonthlyRent);
  if (rentValue === undefined || rentValue === null || rentValue > 20_000) {
    errors.maxMonthlyRent = 'Please enter a monthly rent ceiling between $1 and $20,000.';
  }

  const voucherCap = parseOptionalPositiveNumber(state.voucherPaymentStandardUsd);
  if (voucherCap === null || (voucherCap !== undefined && voucherCap > 20_000)) {
    errors.voucherPaymentStandardUsd =
      'Please enter a valid voucher payment standard between $1 and $20,000, or leave blank.';
  }

  const incomeValue = parseOptionalNonNegativeNumber(state.annualGrossIncomeUsd);
  if (incomeValue === null || (incomeValue !== undefined && incomeValue > 10_000_000)) {
    errors.annualGrossIncomeUsd =
      'Please enter a valid annual pre-tax income in dollars, or leave blank.';
  }

  const exactAge = parseOptionalPositiveNumber(state.applicantAge);
  if (
    exactAge === null ||
    (exactAge !== undefined && (!Number.isInteger(exactAge) || exactAge < 18 || exactAge > 120))
  ) {
    errors.applicantAge = 'Please enter a whole age between 18 and 120, or leave blank.';
  }

  const maxWeight = parseOptionalPositiveNumber(state.maxPetWeightLbs);
  if (maxWeight === null || (maxWeight !== undefined && maxWeight > 300)) {
    errors.maxPetWeightLbs = 'Please enter a pet weight between 1 and 300 pounds, or leave blank.';
  }

  if (!isValidLocalTimeHHMM(state.digestTimeLocal.trim())) {
    errors.digestTimeLocal = 'Please enter a 24-hour time like 08:00.';
  }

  if (Object.keys(errors).length > 0) {
    return { errors };
  }

  const jurisdictions = state.selectedPresetIds.map((presetId, index) => {
    const preset = PRESET_AREAS.find((p) => p.id === presetId) ?? PRESET_AREAS[0];
    return {
      state: preset?.state ?? 'NY',
      countyOrBorough: preset?.countyOrBorough ?? 'Nassau',
      ...(index === 0 && municipalities.length > 0 ? { municipalities } : {}),
    };
  });

  return {
    errors: {},
    payload: {
      name: trimmedName,
      timezone: state.timezone,
      digestTimeLocal: state.digestTimeLocal.trim(),
      structuredCriteria: {
        jurisdictions,
        maxMonthlyRent: rentValue as number,
        minBedrooms: state.minBedrooms,
        pets: {
          required: state.petsRequired,
          ...(state.petsRequired && state.petSpecies.length > 0
            ? { species: state.petSpecies }
            : {}),
          ...(state.petsRequired && maxWeight !== undefined && maxWeight !== null
            ? { maxWeightLbs: maxWeight }
            : {}),
          ...(state.petsRequired ? { isServiceOrEsa: state.isServiceOrEsa } : {}),
        },
        accessibility: {
          stepFreeEntranceRequired: state.stepFreeEntranceRequired,
          elevatorOrGroundFloorRequired: state.elevatorOrGroundFloorRequired,
          adaBathroomRequired: state.adaBathroomRequired,
        },
        amenities: {
          laundry: state.laundry,
          parkingRequired: state.parkingRequired,
          centralAcPreferred: state.centralAcPreferred,
          nearTransitPreferred: state.nearTransitPreferred,
        },
        eligibility: {
          householdSize: state.householdSize,
          ageTier: state.ageTier,
          ...(exactAge !== undefined && exactAge !== null ? { applicantAge: exactAge } : {}),
          ...(incomeValue !== undefined && incomeValue !== null
            ? { annualGrossIncomeUsd: incomeValue }
            : {}),
          ...(voucherCap !== undefined && voucherCap !== null
            ? { voucherPaymentStandardUsd: voucherCap }
            : {}),
          vouchers: state.vouchers,
          includeWaitlistsAndLotteries: state.includeWaitlistsAndLotteries,
        },
      },
    },
  };
}

export interface CriteriaFormFieldsProps {
  state: CriteriaFormState;
  errors: Record<string, string>;
  onChange: (patch: Partial<CriteriaFormState>) => void;
}

export function CriteriaFormFields({ state, errors, onChange }: CriteriaFormFieldsProps) {
  const idPrefix = useId();
  const fieldId = (name: string) => `${idPrefix}-${name}`;

  function togglePreset(id: string) {
    const exists = state.selectedPresetIds.includes(id);
    onChange({
      selectedPresetIds: exists
        ? state.selectedPresetIds.filter((item) => item !== id)
        : [...state.selectedPresetIds, id],
    });
  }

  function toggleVoucher(voucher: VoucherType) {
    const exists = state.vouchers.includes(voucher);
    onChange({
      vouchers: exists ? state.vouchers.filter((v) => v !== voucher) : [...state.vouchers, voucher],
    });
  }

  function toggleSpecies(species: PetSpecies) {
    const exists = state.petSpecies.includes(species);
    onChange({
      petSpecies: exists
        ? state.petSpecies.filter((s) => s !== species)
        : [...state.petSpecies, species],
    });
  }

  return (
    <div className="space-y-8">
      {/* Search Name */}
      <div>
        <label htmlFor={fieldId('name')} className="block text-lg font-bold text-stone-950">
          Name this housing search <span aria-hidden="true">*</span>
        </label>
        <input
          id={fieldId('name')}
          name="name"
          type="text"
          required
          enterKeyHint="next"
          maxLength={120}
          value={state.name}
          onChange={(e) => onChange({ name: e.target.value })}
          aria-invalid={errors.name ? 'true' : undefined}
          aria-describedby={errors.name ? fieldId('name-err') : undefined}
          placeholder="Example: Mom's Long Island Search"
          className="tap-target mt-2 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
        />
        {errors.name ? (
          <p id={fieldId('name-err')} className="mt-1 text-base font-semibold text-red-900">
            {errors.name}
          </p>
        ) : null}
      </div>

      {/* Areas */}
      <fieldset className="space-y-3 rounded-2xl border-2 border-stone-300 bg-white p-5">
        <legend className="px-2 text-lg font-bold text-stone-950">
          Where would you like to live? <span aria-hidden="true">*</span>
        </legend>
        <div className="space-y-3">
          {PRESET_AREAS.map((area) => {
            const cbId = fieldId(`area-${area.id}`);
            return (
              <div key={area.id} className="flex items-center gap-3">
                <input
                  id={cbId}
                  type="checkbox"
                  checked={state.selectedPresetIds.includes(area.id)}
                  onChange={() => togglePreset(area.id)}
                  className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                />
                <label htmlFor={cbId} className="text-lg text-stone-950">
                  {area.label}
                </label>
              </div>
            );
          })}
        </div>
        {errors.areas ? (
          <p className="text-base font-semibold text-red-900">{errors.areas}</p>
        ) : null}

        <div className="pt-3">
          <label
            htmlFor={fieldId('customTowns')}
            className="block text-base font-semibold text-stone-950"
          >
            Specific towns or neighborhoods (optional)
          </label>
          <p id={fieldId('customTowns-help')} className="text-base text-stone-800">
            Separate multiple towns with commas, such as Mineola, Garden City, Astoria.
          </p>
          <input
            id={fieldId('customTowns')}
            type="text"
            value={state.customTowns}
            onChange={(e) => onChange({ customTowns: e.target.value })}
            aria-describedby={fieldId('customTowns-help')}
            className="tap-target mt-2 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
        </div>
      </fieldset>

      {/* Rent */}
      <div>
        <label
          htmlFor={fieldId('maxMonthlyRent')}
          className="block text-lg font-bold text-stone-950"
        >
          What is the most you want to pay per month? <span aria-hidden="true">*</span>
        </label>
        <p id={fieldId('rent-help')} className="mt-1 text-base text-stone-800">
          For voucher holders: enter your voucher payment standard separately below if known;
          leaving it blank skips the rent ceiling filter so you don&apos;t miss voucher-eligible
          units.
        </p>
        <input
          id={fieldId('maxMonthlyRent')}
          name="maxMonthlyRent"
          type="text"
          inputMode="numeric"
          required
          value={state.maxMonthlyRent}
          onChange={(e) => onChange({ maxMonthlyRent: e.target.value })}
          aria-invalid={errors.maxMonthlyRent ? 'true' : undefined}
          aria-describedby={
            errors.maxMonthlyRent
              ? `${fieldId('rent-help')} ${fieldId('rent-err')}`
              : fieldId('rent-help')
          }
          placeholder="1600"
          className="tap-target mt-2 w-full max-w-xs rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
        />
        {errors.maxMonthlyRent ? (
          <p id={fieldId('rent-err')} className="mt-1 text-base font-semibold text-red-900">
            {errors.maxMonthlyRent}
          </p>
        ) : null}
      </div>

      {/* Bedrooms */}
      <fieldset className="space-y-3 rounded-2xl border-2 border-stone-300 bg-white p-5">
        <legend className="px-2 text-lg font-bold text-stone-950">Minimum bedrooms</legend>
        <div className="space-y-3">
          {BEDROOM_OPTIONS.map((opt) => {
            const radioId = fieldId(`br-${opt.value}`);
            return (
              <div key={opt.value} className="flex items-center gap-3">
                <input
                  id={radioId}
                  type="radio"
                  name={`${idPrefix}-minBedrooms`}
                  checked={state.minBedrooms === opt.value}
                  onChange={() => onChange({ minBedrooms: opt.value })}
                  className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                />
                <label htmlFor={radioId} className="text-lg text-stone-950">
                  {opt.label}
                </label>
              </div>
            );
          })}
        </div>
      </fieldset>

      {/* Mobility & Accessibility */}
      <fieldset className="space-y-3 rounded-2xl border-2 border-stone-300 bg-white p-5">
        <legend className="px-2 text-lg font-bold text-stone-950">Mobility & Accessibility</legend>
        <div className="flex items-start gap-3">
          <input
            id={fieldId('elevator')}
            type="checkbox"
            checked={state.elevatorOrGroundFloorRequired}
            onChange={(e) => onChange({ elevatorOrGroundFloorRequired: e.target.checked })}
            className="mt-1 h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
          <label htmlFor={fieldId('elevator')} className="text-lg text-stone-950">
            Do you need an elevator or ground-floor entrance (no stairs)?
          </label>
        </div>
        <div className="flex items-start gap-3">
          <input
            id={fieldId('stepFree')}
            type="checkbox"
            checked={state.stepFreeEntranceRequired}
            onChange={(e) => onChange({ stepFreeEntranceRequired: e.target.checked })}
            className="mt-1 h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
          <label htmlFor={fieldId('stepFree')} className="text-lg text-stone-950">
            Step-free entrance required (no front stoop steps)
          </label>
        </div>
        <div className="flex items-start gap-3">
          <input
            id={fieldId('adaBathroom')}
            type="checkbox"
            checked={state.adaBathroomRequired}
            onChange={(e) => onChange({ adaBathroomRequired: e.target.checked })}
            className="mt-1 h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
          <label htmlFor={fieldId('adaBathroom')} className="text-lg text-stone-950">
            Need accessible / grab-bar friendly bathroom (we will remind you to verify this)
          </label>
        </div>
      </fieldset>

      {/* Pets */}
      <fieldset className="space-y-3 rounded-2xl border-2 border-stone-300 bg-white p-5">
        <legend className="px-2 text-lg font-bold text-stone-950">Pets & Assistance Animals</legend>
        <div className="flex items-start gap-3">
          <input
            id={fieldId('petsRequired')}
            type="checkbox"
            checked={state.petsRequired}
            onChange={(e) => onChange({ petsRequired: e.target.checked })}
            className="mt-1 h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
          <label htmlFor={fieldId('petsRequired')} className="text-lg text-stone-950">
            The home must allow a pet or assistance animal
          </label>
        </div>

        {state.petsRequired ? (
          <div className="space-y-4 border-t-2 border-stone-200 pt-4">
            <div className="flex flex-wrap gap-6">
              {PET_SPECIES_OPTIONS.map((sp) => {
                const spId = fieldId(`pet-${sp.value}`);
                return (
                  <div key={sp.value} className="flex items-center gap-2">
                    <input
                      id={spId}
                      type="checkbox"
                      checked={state.petSpecies.includes(sp.value)}
                      onChange={() => toggleSpecies(sp.value)}
                      className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                    />
                    <label htmlFor={spId} className="text-lg text-stone-950">
                      {sp.label}
                    </label>
                  </div>
                );
              })}
            </div>

            <div>
              <label
                htmlFor={fieldId('maxPetWeight')}
                className="block text-base font-semibold text-stone-950"
              >
                Approximate weight in pounds (optional)
              </label>
              <input
                id={fieldId('maxPetWeight')}
                type="text"
                inputMode="numeric"
                value={state.maxPetWeightLbs}
                onChange={(e) => onChange({ maxPetWeightLbs: e.target.value })}
                className="tap-target mt-1 w-full max-w-[160px] rounded-xl border-2 border-stone-600 bg-white px-4 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
              />
              {errors.maxPetWeightLbs ? (
                <p className="mt-1 text-base font-semibold text-red-900">
                  {errors.maxPetWeightLbs}
                </p>
              ) : null}
            </div>

            <div className="flex items-start gap-3">
              <input
                id={fieldId('isServiceOrEsa')}
                type="checkbox"
                checked={state.isServiceOrEsa}
                onChange={(e) => onChange({ isServiceOrEsa: e.target.checked })}
                className="mt-1 h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
              />
              <label htmlFor={fieldId('isServiceOrEsa')} className="text-base text-stone-950">
                Service animal or emotional support animal (Fair Housing law exempts these from
                no-pet rules)
              </label>
            </div>
          </div>
        ) : null}
      </fieldset>

      {/* Amenities */}
      <fieldset className="space-y-4 rounded-2xl border-2 border-stone-300 bg-white p-5">
        <legend className="px-2 text-lg font-bold text-stone-950">Everyday Comforts</legend>

        <div className="space-y-2">
          <p className="text-base font-semibold text-stone-950">Laundry</p>
          {LAUNDRY_OPTIONS.map((opt) => {
            const laundryId = fieldId(`laundry-${opt.value}`);
            return (
              <div key={opt.value} className="flex items-center gap-3">
                <input
                  id={laundryId}
                  type="radio"
                  name={`${idPrefix}-laundry`}
                  checked={state.laundry === opt.value}
                  onChange={() => onChange({ laundry: opt.value })}
                  className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                />
                <label htmlFor={laundryId} className="text-lg text-stone-950">
                  {opt.label}
                </label>
              </div>
            );
          })}
        </div>

        <div className="space-y-3 border-t-2 border-stone-200 pt-3">
          <div className="flex items-center gap-3">
            <input
              id={fieldId('parking')}
              type="checkbox"
              checked={state.parkingRequired}
              onChange={(e) => onChange({ parkingRequired: e.target.checked })}
              className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
            <label htmlFor={fieldId('parking')} className="text-lg text-stone-950">
              Parking required
            </label>
          </div>
          <div className="flex items-center gap-3">
            <input
              id={fieldId('centralAc')}
              type="checkbox"
              checked={state.centralAcPreferred}
              onChange={(e) => onChange({ centralAcPreferred: e.target.checked })}
              className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
            <label htmlFor={fieldId('centralAc')} className="text-lg text-stone-950">
              Prefer central air conditioning
            </label>
          </div>
          <div className="flex items-center gap-3">
            <input
              id={fieldId('nearTransit')}
              type="checkbox"
              checked={state.nearTransitPreferred}
              onChange={(e) => onChange({ nearTransitPreferred: e.target.checked })}
              className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
            <label htmlFor={fieldId('nearTransit')} className="text-lg text-stone-950">
              Prefer walking distance to bus or train
            </label>
          </div>
        </div>
      </fieldset>

      {/* Household & Eligibility */}
      <fieldset className="space-y-5 rounded-2xl border-2 border-stone-300 bg-white p-5">
        <legend className="px-2 text-lg font-bold text-stone-950">
          Household details for senior & affordable programs
        </legend>

        <div>
          <label
            htmlFor={fieldId('householdSize')}
            className="block text-base font-semibold text-stone-950"
          >
            Number of people in household
          </label>
          <select
            id={fieldId('householdSize')}
            value={state.householdSize}
            onChange={(e) => onChange({ householdSize: Number(e.target.value) })}
            className="tap-target mt-1 w-full max-w-xs rounded-xl border-2 border-stone-600 bg-white px-4 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? 'person' : 'people'}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-2">
          <p className="text-base font-semibold text-stone-950">
            Age bracket (used for 55+ and 62+ senior buildings)
          </p>
          {AGE_TIER_OPTIONS.map((opt) => {
            const ageId = fieldId(`age-${opt.value}`);
            return (
              <div key={opt.value} className="flex items-center gap-3">
                <input
                  id={ageId}
                  type="radio"
                  name={`${idPrefix}-ageTier`}
                  checked={state.ageTier === opt.value}
                  onChange={() => onChange({ ageTier: opt.value })}
                  className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                />
                <label htmlFor={ageId} className="text-lg text-stone-950">
                  {opt.label}
                </label>
              </div>
            );
          })}
        </div>

        <div>
          <label
            htmlFor={fieldId('applicantAge')}
            className="block text-base font-semibold text-stone-950"
          >
            Exact age (optional)
          </label>
          <input
            id={fieldId('applicantAge')}
            type="text"
            inputMode="numeric"
            value={state.applicantAge}
            onChange={(e) => onChange({ applicantAge: e.target.value })}
            aria-invalid={errors.applicantAge ? 'true' : undefined}
            placeholder="70"
            className="tap-target mt-1 w-full max-w-[140px] rounded-xl border-2 border-stone-600 bg-white px-4 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
          {errors.applicantAge ? (
            <p className="mt-1 text-base font-semibold text-red-900">{errors.applicantAge}</p>
          ) : null}
        </div>

        <div className="space-y-2 border-t-2 border-stone-200 pt-4">
          <p className="text-base font-semibold text-stone-950">Rental vouchers (if any)</p>
          {VOUCHER_OPTIONS.map((v) => {
            const vId = fieldId(`voucher-${v.value}`);
            return (
              <div key={v.value} className="flex items-center gap-3">
                <input
                  id={vId}
                  type="checkbox"
                  checked={state.vouchers.includes(v.value)}
                  onChange={() => toggleVoucher(v.value)}
                  className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                />
                <label htmlFor={vId} className="text-lg text-stone-950">
                  {v.label}
                </label>
              </div>
            );
          })}
        </div>

        {state.vouchers.length > 0 ? (
          <div>
            <label
              htmlFor={fieldId('voucherCap')}
              className="block text-base font-semibold text-stone-950"
            >
              Voucher payment standard per month (optional, in dollars)
            </label>
            <input
              id={fieldId('voucherCap')}
              type="text"
              inputMode="numeric"
              value={state.voucherPaymentStandardUsd}
              onChange={(e) => onChange({ voucherPaymentStandardUsd: e.target.value })}
              placeholder="2400"
              className="tap-target mt-1 w-full max-w-xs rounded-xl border-2 border-stone-600 bg-white px-4 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
            {errors.voucherPaymentStandardUsd ? (
              <p className="mt-1 text-base font-semibold text-red-900">
                {errors.voucherPaymentStandardUsd}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="rounded-xl border-2 border-emerald-900 bg-emerald-50 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={fieldId('annualIncome')} className="text-lg font-bold text-stone-950">
              Annual household pre-tax income (optional, USD)
            </label>
            <span className="rounded-full border-2 border-emerald-900 bg-white px-3 py-0.5 text-sm font-bold text-emerald-950">
              Private — checked on our server only, never shared with AI
            </span>
          </div>
          <p id={fieldId('income-help')} className="mt-2 text-base text-stone-900">
            Used solely on our server to compare against official FY 2026 HUD income limits. Never
            sent to AI models and never shown to collaborators.
          </p>
          <input
            id={fieldId('annualIncome')}
            name="annualGrossIncomeUsd"
            type="text"
            inputMode="numeric"
            value={state.annualGrossIncomeUsd}
            onChange={(e) => onChange({ annualGrossIncomeUsd: e.target.value })}
            aria-describedby={fieldId('income-help')}
            aria-invalid={errors.annualGrossIncomeUsd ? 'true' : undefined}
            placeholder="Example: 42000"
            className="tap-target mt-3 w-full max-w-xs rounded-xl border-2 border-emerald-900 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
          {errors.annualGrossIncomeUsd ? (
            <p className="mt-1 text-base font-semibold text-red-900">
              {errors.annualGrossIncomeUsd}
            </p>
          ) : null}
        </div>

        <div className="flex items-start gap-3">
          <input
            id={fieldId('waitlists')}
            type="checkbox"
            checked={state.includeWaitlistsAndLotteries}
            onChange={(e) => onChange({ includeWaitlistsAndLotteries: e.target.checked })}
            className="mt-1 h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
          <label htmlFor={fieldId('waitlists')} className="text-lg text-stone-950">
            Include open waitlists and affordable housing lotteries
          </label>
        </div>
      </fieldset>

      {/* Schedule */}
      <fieldset className="space-y-4 rounded-2xl border-2 border-stone-300 bg-white p-5">
        <legend className="px-2 text-lg font-bold text-stone-950">Daily Email Schedule</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor={fieldId('timezone')}
              className="block text-base font-semibold text-stone-950"
            >
              Time zone
            </label>
            <select
              id={fieldId('timezone')}
              value={state.timezone}
              onChange={(e) => onChange({ timezone: e.target.value })}
              className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-3 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            >
              {US_TIMEZONE_OPTIONS.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor={fieldId('digestTime')}
              className="block text-base font-semibold text-stone-950"
            >
              Preferred daily email time (24-hour HH:mm)
            </label>
            <input
              id={fieldId('digestTime')}
              type="text"
              value={state.digestTimeLocal}
              onChange={(e) => onChange({ digestTimeLocal: e.target.value })}
              placeholder="08:00"
              aria-invalid={errors.digestTimeLocal ? 'true' : undefined}
              className="tap-target mt-1 w-full max-w-[160px] rounded-xl border-2 border-stone-600 bg-white px-4 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
            {errors.digestTimeLocal ? (
              <p className="mt-1 text-base font-semibold text-red-900">{errors.digestTimeLocal}</p>
            ) : null}
          </div>
        </div>
      </fieldset>
    </div>
  );
}
