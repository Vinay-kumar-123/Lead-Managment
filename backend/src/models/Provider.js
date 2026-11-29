import mongoose from 'mongoose';
import {
  normalizeKeywords,
  buildProviderSearchTokens,
  buildProviderLocationTokens,
} from '../config/searchDictionary.js';

const providerSchema = new mongoose.Schema(
  {
    businessName: {
      type: String,
      required: [true, 'Business name is required'],
      trim: true,
    },
    providerName: {
      type: String,
      trim: true,
      default: '',
    },
    slug: {
      type: String,
      required: [true, 'Provider slug is required'],
      unique: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    description: {
      type: String,
      required: [true, 'Description is required'],
      trim: true,
    },
    category: {
      type: String,
      required: [true, 'Category is required'],
      trim: true,
      index: true,
    },
    categorySlug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    subcategory: {
      type: String,
      trim: true,
      default: '',
    },
    subcategorySlug: {
      type: String,
      trim: true,
      lowercase: true,
      default: '',
      index: true,
    },
    services: {
      type: [String],
      default: [],
    },
    keywords: {
      type: [String],
      default: [],
    },
    searchTokens: {
      type: [String],
      default: [],
    },
    locationTokens: {
      type: [String],
      default: [],
    },
    accountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ProviderAccount',
      default: null,
      index: true,
    },
    googleSub: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    experienceYears: {
      type: Number,
      default: 0,
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: '',
    },
    contactNumber: {
      type: String,
      trim: true,
      default: '',
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: '',
    },
    address: {
      type: String,
      trim: true,
      default: '',
    },
    city: {
      type: String,
      required: [true, 'City is required'],
      trim: true,
      index: true,
    },
    state: {
      type: String,
      trim: true,
      default: '',
    },
    pinCode: {
      type: String,
      trim: true,
      default: '',
    },
    serviceAreas: {
      type: [String],
      default: [],
    },
    website: {
      type: String,
      trim: true,
      default: '',
    },
    logo: {
      type: String,
      default: '',
    },
    coverImage: {
      type: String,
      default: '',
    },
    shopImage: {
      url: { type: String, default: '' },
      publicId: { type: String, default: '' },
      originalName: { type: String, default: '' },
      mimeType: { type: String, default: '' },
      size: { type: Number, default: 0 },
      uploadedAt: { type: Date, default: null },
    },
    gallery: {
      type: [String],
      default: [],
    },
    sourceApplicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Lead',
      default: null,
      index: true,
    },
    sourceReferenceId: {
      type: String,
      default: '',
      index: true,
    },
    verificationStatus: {
      type: String,
      enum: ['UNVERIFIED', 'VERIFIED', 'REVOKED'],
      default: 'VERIFIED',
      index: true,
    },
    publicationStatus: {
      type: String,
      enum: ['DRAFT', 'PUBLISHED', 'ARCHIVED'],
      default: 'DRAFT',
      index: true,
    },
    publicationConsent: {
      type: Boolean,
      default: false,
    },
    consentToDisplayPhone: {
      type: Boolean,
      default: true,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    publishedAt: {
      type: Date,
      default: null,
    },
    metaTitle: {
      type: String,
      trim: true,
      default: '',
    },
    metaDescription: {
      type: String,
      trim: true,
      default: '',
    },
    isDevSample: {
      type: Boolean,
      default: false,
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: String,
      trim: true,
      default: '',
    },
    deleteReason: {
      type: String,
      trim: true,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

providerSchema.pre('save', function (next) {
  this.keywords = normalizeKeywords(this.keywords);
  this.searchTokens = buildProviderSearchTokens(this);
  this.locationTokens = buildProviderLocationTokens(this);
  next();
});

// Compound indexes for optimized public provider queries & search
// Note: searchTokens and locationTokens are kept in SEPARATE compound indexes
// because MongoDB forbids compound multikey indexes on two array fields.
providerSchema.index({ verificationStatus: 1, publicationStatus: 1, categorySlug: 1 });
providerSchema.index({ verificationStatus: 1, publicationStatus: 1, city: 1 });
providerSchema.index({ isDeleted: 1, verificationStatus: 1, publicationStatus: 1 });
providerSchema.index({ isDeleted: 1, verificationStatus: 1, publicationStatus: 1, subcategorySlug: 1, city: 1 });
providerSchema.index({ isDeleted: 1, verificationStatus: 1, publicationStatus: 1, searchTokens: 1 });
providerSchema.index({ isDeleted: 1, verificationStatus: 1, publicationStatus: 1, locationTokens: 1 });

export const Provider = mongoose.model('Provider', providerSchema);
export default Provider;
