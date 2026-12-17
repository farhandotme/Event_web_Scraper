import mongoose from "mongoose";

export function eventModel(connection) {
  if (connection.models.Event) return connection.models.Event;
  const schema = new mongoose.Schema(
    {
      title: { type: String, required: true },
      slug: { type: String, required: true, unique: true },
      summary: { type: String, required: true },
      description: { type: String, required: true },
      category: { type: String, required: true, index: true },
      categoryId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Category",
        index: true,
      },
      organizerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Organizer",
        index: true,
      },
      affiliatePlatformId: { type: mongoose.Schema.Types.ObjectId, ref: "AffiliatePlatform", default: null, index: true },
      affiliateUrl: { type: String, default: "", maxlength: 2048 },
      affiliateClicks: { type: Number, default: 0, min: 0 },
      ageLimit: { type: String, default: "All ages", maxlength: 30 },
      tags: { type: [String], default: [] },
      organizer: { type: String, default: "", maxlength: 150 },
      features: {
        outdoorEvent: { type: Boolean, default: false },
        smokingZone: { type: Boolean, default: false },
        kidsAllowed: { type: Boolean, default: false },
        wheelchairAccess: { type: Boolean, default: false },
      },
      filterTags: { type: [String], default: [] },
      additionalInfo: {
        type: [
          {
            label: { type: String, maxlength: 100 },
            value: { type: String, maxlength: 1000 },
          },
        ],
        default: [],
      },
      terms: { type: String, default: "", maxlength: 10000 },
      portraitBannerKey: String,
      landscapeBannerKeys: { type: [String], default: [] },
      galleryKeys: { type: [String], default: [] },
      featured: { type: Boolean, default: false },
      trending: { type: Boolean, default: false, index: true },
      isPremium: { type: Boolean, default: false, index: true },
      premium: { type: Boolean, default: false, index: true },
      views: { type: Number, default: 0, min: 0 },
      bookingFee: {
        name: { type: String, default: "Booking Fee", maxlength: 80 },
        kind: { type: String, enum: ["FLAT", "PERCENT"], default: "FLAT" },
        value: { type: Number, min: 0, default: 0 },
        applyOn: {
          type: String,
          enum: ["PER_ORDER", "PER_TICKET"],
          default: "PER_ORDER",
        },
      },
      status: {
        type: String,
        enum: ["DRAFT", "PUBLISHED", "ARCHIVED"],
        default: "DRAFT",
        index: true,
      },
      venueId: { type: mongoose.Schema.Types.ObjectId, ref: "Venue", required: true, index: true },
      seoTitle: String,
      seoDescription: String,
      imageKey: String,
    },
    { timestamps: true },
  );
  schema.index({ status: 1, venueId: 1, createdAt: -1 });
  schema.index({ status: 1, categoryId: 1, createdAt: -1 });
  schema.index({ status: 1, organizerId: 1, createdAt: -1 });
  schema.index({ featured: 1, status: 1, createdAt: -1 });
  return connection.model("Event", schema);
}
