// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  BETA_FEATURES_STORAGE_KEY,
  DEFAULT_BETA_FEATURES,
  normalizeBetaFeatures,
  useBetaFeatures,
} from './beta-features'

describe('normalizeBetaFeatures', () => {
  it('defaults malformed or missing values to off', () => {
    expect(normalizeBetaFeatures(undefined)).toEqual(DEFAULT_BETA_FEATURES)
    expect(normalizeBetaFeatures({ office: 'yes', autoPrediction: 'yes', commander: 'yes' })).toEqual({
      office: false,
      autoPrediction: false,
      commander: false,
    })
    expect(normalizeBetaFeatures({ office: 1, autoPrediction: 1, commander: 1 })).toEqual({
      office: false,
      autoPrediction: false,
      commander: false,
    })
  })

  it('accepts explicit on values independently', () => {
    expect(normalizeBetaFeatures({ office: true })).toEqual({ office: true, autoPrediction: false, commander: false })
    expect(normalizeBetaFeatures({ autoPrediction: true })).toEqual({ office: false, autoPrediction: true, commander: false })
    expect(normalizeBetaFeatures({ commander: true })).toEqual({ office: false, autoPrediction: false, commander: true })
    expect(normalizeBetaFeatures({ office: true, autoPrediction: true, commander: true })).toEqual({
      office: true,
      autoPrediction: true,
      commander: true,
    })
  })
})

describe('useBetaFeatures', () => {
  beforeEach(() => {
    localStorage.removeItem(BETA_FEATURES_STORAGE_KEY)
    useBetaFeatures.setState(DEFAULT_BETA_FEATURES)
  })

  afterEach(() => {
    localStorage.removeItem(BETA_FEATURES_STORAGE_KEY)
    useBetaFeatures.setState(DEFAULT_BETA_FEATURES)
  })

  it('starts with Office, Auto Prediction, and Commander hidden', () => {
    expect(useBetaFeatures.getState().office).toBe(false)
    expect(useBetaFeatures.getState().autoPrediction).toBe(false)
    expect(useBetaFeatures.getState().commander).toBe(false)
  })

  it('records the Office, Auto Prediction, and Commander beta preferences', () => {
    useBetaFeatures.getState().setOffice(true)
    expect(useBetaFeatures.getState().office).toBe(true)
    useBetaFeatures.getState().setOffice(false)
    expect(useBetaFeatures.getState().office).toBe(false)

    useBetaFeatures.getState().setAutoPrediction(true)
    expect(useBetaFeatures.getState().autoPrediction).toBe(true)
    useBetaFeatures.getState().setAutoPrediction(false)
    expect(useBetaFeatures.getState().autoPrediction).toBe(false)

    useBetaFeatures.getState().setCommander(true)
    expect(useBetaFeatures.getState().commander).toBe(true)
    useBetaFeatures.getState().setCommander(false)
    expect(useBetaFeatures.getState().commander).toBe(false)
  })
})
